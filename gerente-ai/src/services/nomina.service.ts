import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';
import { CifradoService } from './cifrado.service';
import { NegociosService } from './negocios.service';
import { CreatePagoNominaDto } from '../dto/nomina/create-pago-nomina.dto';
import { UpdatePagoNominaDto } from '../dto/nomina/update-pago-nomina.dto';
import { QueryPagoNominaDto } from '../dto/nomina/query-pago-nomina.dto';

@Injectable()
export class NominaService {
  private readonly logger = new Logger(NominaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly negociosService: NegociosService,
    private readonly cifrado: CifradoService,
  ) {}

  /**
   * Solo el dueño del negocio ve la nomina.
   *
   * MASTER entra porque es la plataforma, no un usuario. El resto —incluidos
   * los administradores de sede, que para todo lo demas tienen permiso de
   * escritura— se queda fuera: lo que gana cada trabajador no es informacion
   * operativa del local.
   */
  private async exigirDuenoDelNegocio(
    negocioId: string,
    userId: string,
    rolGlobal: string,
  ): Promise<void> {
    if (rolGlobal === 'MASTER') return;

    const esDueno = await this.prisma.usuarioNegocio.findUnique({
      where: { usuarioId_negocioId: { usuarioId: userId, negocioId } },
    });

    if (!esDueno) {
      throw new ForbiddenException(
        'Solo el dueño del negocio puede ver o registrar la nómina',
      );
    }
  }

  /**
   * Un pago tal como sale del servicio: descifrado y con los montos ya como
   * numeros.
   *
   * Las filas guardadas antes del cifrado se leen igual: `descifrar` devuelve
   * tal cual lo que no tiene formato cifrado. Asi conviven sin migracion de
   * datos, que no se podia hacer en SQL porque la clave vive en la
   * aplicacion.
   */
  private aVistaDeNomina(fila: {
    id: string;
    nombreTrabajador: string;
    porcentajePago: string;
    montoExacto: string;
    fechaPago: Date;
    sedeId: string;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      ...fila,
      nombreTrabajador: this.cifrado.descifrar(fila.nombreTrabajador),
      porcentajePago: this.cifrado.descifrarNumero(fila.porcentajePago),
      montoExacto: this.cifrado.descifrarNumero(fila.montoExacto),
    };
  }

  /**
   * Registra un pago de nómina cumpliendo las reglas de negocio:
   * - Los 3 campos (nombreTrabajador, porcentajePago, montoExacto) son obligatorios.
   * - Porcentaje de pago entre 0 y 100.
   * - Monto exacto > 0.
   */
  async create(userId: string, rolGlobal: string, dto: CreatePagoNominaDto) {
    const nombre = dto.nombreTrabajador?.trim();

    // Criterio 1: Los 3 campos de la especificación son obligatorios
    if (!nombre) {
      throw new BadRequestException('El nombre del trabajador es obligatorio');
    }
    if (dto.porcentajePago === undefined || dto.porcentajePago === null) {
      throw new BadRequestException('El porcentaje de pago es obligatorio');
    }
    if (dto.montoExacto === undefined || dto.montoExacto === null) {
      throw new BadRequestException('El monto exacto es obligatorio');
    }

    // Criterio 2: Porcentaje entre 0 y 100; monto > 0
    if (
      typeof dto.porcentajePago !== 'number' ||
      isNaN(dto.porcentajePago) ||
      dto.porcentajePago < 0 ||
      dto.porcentajePago > 100
    ) {
      throw new BadRequestException(
        'El porcentaje de pago debe ser un número entre 0 y 100',
      );
    }

    if (
      typeof dto.montoExacto !== 'number' ||
      isNaN(dto.montoExacto) ||
      dto.montoExacto <= 0
    ) {
      throw new BadRequestException(
        'El monto exacto debe ser un número mayor a 0',
      );
    }

    if (!dto.sedeId) {
      throw new BadRequestException('La sede es obligatoria');
    }

    const sede = await this.prisma.sede.findUnique({
      where: { id: dto.sedeId },
    });
    if (!sede) {
      throw new NotFoundException('La sede indicada no existe');
    }

    // Nomina es del dueño, no de la sede: un administrador de local puede
    // registrar ventas y gastos, pero los sueldos de sus compañeros no son
    // asunto suyo. Por eso aqui no vale `verificarAccesoSede`, que deja pasar
    // a cualquier miembro.
    await this.exigirDuenoDelNegocio(sede.negocioId, userId, rolGlobal);

    let fechaPago: Date | undefined;
    if (dto.fechaPago) {
      const parsed = new Date(dto.fechaPago);
      if (isNaN(parsed.getTime())) {
        throw new BadRequestException('La fecha de pago no es válida');
      }
      fechaPago = parsed;
    }

    const creado = await this.prisma.pagoNomina.create({
      data: {
        nombreTrabajador: this.cifrado.cifrar(nombre),
        porcentajePago: this.cifrado.cifrarNumero(dto.porcentajePago),
        montoExacto: this.cifrado.cifrarNumero(dto.montoExacto),
        fechaPago,
        sedeId: dto.sedeId,
      },
    });

    // El log dice QUE paso y DONDE, nunca a quien ni cuanto: un log con
    // sueldos deshace el cifrado, porque los logs se copian, se reenvian y se
    // leen desde sitios donde nadie pidio permiso.
    this.logger.log(`Pago de nomina registrado en sede ${dto.sedeId}`);

    return this.aVistaDeNomina(creado);
  }

  /**
   * Criterio 3: Consulta de pagos registrados por trabajador y filtros avanzados.
   */
  async findAll(
    userId: string,
    rolGlobal: string,
    query: QueryPagoNominaDto = {},
  ) {
    const visibles = await this.negociosService.filtroDeSedes(
      userId,
      rolGlobal,
      query.sedeId,
    );

    const where: Prisma.PagoNominaWhereInput = {
      sedeId: visibles,
    };

    const trabajadorTerm = (query.trabajador || query.nombreTrabajador)?.trim();

    if (query.fechaInicio || query.fechaFin) {
      where.fechaPago = {};
      if (query.fechaInicio) {
        where.fechaPago.gte = new Date(query.fechaInicio);
      }
      if (query.fechaFin) {
        where.fechaPago.lte = new Date(query.fechaFin);
      }
    }

    const filas = await this.prisma.pagoNomina.findMany({
      where,
      orderBy: { fechaPago: 'desc' },
    });

    const pagos = filas.map((fila) => this.aVistaDeNomina(fila));

    // El filtro por trabajador se resuelve aqui y no en SQL: sobre texto
    // cifrado un LIKE no encuentra nada. Se puede hacer en memoria sin
    // problema porque la consulta ya viene acotada a las sedes del usuario y
    // una nomina tiene el tamaño de un negocio pequeño, no de un historico.
    if (!trabajadorTerm) return pagos;

    const buscado = trabajadorTerm.toLowerCase();
    return pagos.filter((pago) =>
      pago.nombreTrabajador.toLowerCase().includes(buscado),
    );
  }

  /**
   * Consulta directa del historial de pagos acumulados de un trabajador.
   */
  async findByTrabajador(
    userId: string,
    rolGlobal: string,
    nombreTrabajador: string,
    sedeId?: string,
  ) {
    const term = nombreTrabajador?.trim();
    if (!term) {
      throw new BadRequestException('Debe indicar el nombre del trabajador');
    }

    return this.findAll(userId, rolGlobal, {
      sedeId,
      trabajador: term,
    });
  }

  /**
   * Consulta de un pago individual por ID verificando acceso multitenant.
   */
  async findOne(id: string, userId: string, rolGlobal: string) {
    const pago = await this.cargar(id);
    await this.verificarAccesoAlPago(pago.sedeId, userId, rolGlobal);
    return this.aVistaDeNomina(pago);
  }

  async update(
    id: string,
    userId: string,
    rolGlobal: string,
    dto: UpdatePagoNominaDto,
  ) {
    const pago = await this.cargar(id);
    await this.verificarAccesoAlPago(pago.sedeId, userId, rolGlobal);

    const data: Prisma.PagoNominaUpdateInput = {};

    if (dto.nombreTrabajador !== undefined) {
      const nombre = dto.nombreTrabajador.trim();
      if (!nombre) {
        throw new BadRequestException(
          'El nombre del trabajador no puede estar vacío',
        );
      }
      data.nombreTrabajador = this.cifrado.cifrar(nombre);
    }

    if (dto.porcentajePago !== undefined) {
      if (
        typeof dto.porcentajePago !== 'number' ||
        isNaN(dto.porcentajePago) ||
        dto.porcentajePago < 0 ||
        dto.porcentajePago > 100
      ) {
        throw new BadRequestException(
          'El porcentaje de pago debe ser un número entre 0 y 100',
        );
      }
      data.porcentajePago = this.cifrado.cifrarNumero(dto.porcentajePago);
    }

    if (dto.montoExacto !== undefined) {
      if (
        typeof dto.montoExacto !== 'number' ||
        isNaN(dto.montoExacto) ||
        dto.montoExacto <= 0
      ) {
        throw new BadRequestException(
          'El monto exacto debe ser un número mayor a 0',
        );
      }
      data.montoExacto = this.cifrado.cifrarNumero(dto.montoExacto);
    }

    if (dto.fechaPago !== undefined) {
      const parsed = new Date(dto.fechaPago);
      if (isNaN(parsed.getTime())) {
        throw new BadRequestException('La fecha de pago no es válida');
      }
      data.fechaPago = parsed;
    }

    const actualizado = await this.prisma.pagoNomina.update({
      where: { id },
      data,
    });

    this.logger.log(`Pago de nomina ${id} actualizado`);

    return this.aVistaDeNomina(actualizado);
  }

  async remove(id: string, userId: string, rolGlobal: string) {
    const pago = await this.cargar(id);
    await this.verificarAccesoAlPago(pago.sedeId, userId, rolGlobal);

    const borrado = await this.prisma.pagoNomina.delete({ where: { id } });

    return this.aVistaDeNomina(borrado);
  }

  private async cargar(id: string) {
    const pago = await this.prisma.pagoNomina.findUnique({
      where: { id },
    });
    if (!pago) {
      throw new NotFoundException(`Pago de nómina con id ${id} no encontrado`);
    }
    return pago;
  }

  /**
   * Acceso a un pago concreto: tambien solo el dueño.
   *
   * `opciones` desaparecio porque aqui ya no hay dos niveles: leer la nomina
   * es tan sensible como escribirla. Quien no es dueño no entra ni a mirar.
   */
  private async verificarAccesoAlPago(
    sedeId: string,
    userId: string,
    rolGlobal: string,
  ) {
    const sede = await this.prisma.sede.findUnique({ where: { id: sedeId } });
    if (!sede) {
      throw new NotFoundException(
        'La sede asociada a este pago de nómina ya no existe',
      );
    }

    await this.exigirDuenoDelNegocio(sede.negocioId, userId, rolGlobal);
  }
}
