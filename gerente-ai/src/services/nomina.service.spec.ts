import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NominaService } from './nomina.service';
import { PrismaService } from './prisma.service';
import { CifradoService } from './cifrado.service';
import { NegociosService } from './negocios.service';
import { CreatePagoNominaDto } from '../dto/nomina/create-pago-nomina.dto';

type MockFn = jest.Mock;

/**
 * SCRUM-56: la nomina se guarda cifrada y solo la ve el dueño.
 *
 * Estas pruebas cambiaron de contrato a proposito: antes comprobaban que el
 * monto llegaba a la base como Decimal y que el filtro por trabajador viajaba
 * en el WHERE. Las dos cosas dejaron de ser ciertas —un numero cifrado no es
 * un numero, y sobre texto cifrado un LIKE no encuentra nada—, asi que ahora
 * comprueban lo que si tiene que pasar: que lo que se escribe no se puede
 * leer, y que lo que se devuelve si.
 */
const CLAVE_DE_PRUEBA = 'a'.repeat(64);

interface MockPrisma {
  sede: { findUnique: MockFn };
  usuarioNegocio: { findUnique: MockFn };
  pagoNomina: {
    create: MockFn;
    findMany: MockFn;
    findUnique: MockFn;
    update: MockFn;
    delete: MockFn;
  };
}

describe('NominaService', () => {
  let service: NominaService;
  let cifrado: CifradoService;
  let prisma: MockPrisma;
  let negociosService: {
    verificarAccesoSede: MockFn;
    filtroDeSedes: MockFn;
  };

  /** Una fila tal como esta en la base: cifrada. */
  const filaCifrada = (nombre: string, porcentaje: number, monto: number) => ({
    id: 'pago-1',
    nombreTrabajador: cifrado.cifrar(nombre),
    porcentajePago: cifrado.cifrarNumero(porcentaje),
    montoExacto: cifrado.cifrarNumero(monto),
    fechaPago: new Date('2026-12-16T12:00:00Z'),
    sedeId: 'sede-1',
    createdAt: new Date('2026-12-16T12:00:00Z'),
    updatedAt: new Date('2026-12-16T12:00:00Z'),
  });

  const sedeMock = {
    id: 'sede-1',
    negocioId: 'negocio-1',
    nombre: 'Sede Principal',
  };

  beforeEach(() => {
    process.env.DATOS_ENCRYPTION_KEY = CLAVE_DE_PRUEBA;
    cifrado = new CifradoService();

    prisma = {
      sede: {
        findUnique: jest.fn().mockResolvedValue(sedeMock),
      },
      // Por aqui se comprueba que quien consulta es el dueño del negocio.
      usuarioNegocio: {
        findUnique: jest.fn().mockResolvedValue({ usuarioId: 'user-1' }),
      },
      pagoNomina: {
        create: jest
          .fn()
          .mockImplementation(
            ({ data }: { data: Prisma.PagoNominaUncheckedCreateInput }) =>
              Promise.resolve({
                id: 'pago-1',
                ...data,
                fechaPago: data.fechaPago || new Date('2026-11-04T12:00:00Z'),
                createdAt: new Date('2026-11-04T12:00:00Z'),
                updatedAt: new Date('2026-11-04T12:00:00Z'),
              }),
          ),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };

    negociosService = {
      verificarAccesoSede: jest.fn().mockResolvedValue(undefined),
      filtroDeSedes: jest.fn().mockResolvedValue({ in: ['sede-1'] }),
    };

    service = new NominaService(
      prisma as unknown as PrismaService,
      negociosService as unknown as NegociosService,
      cifrado,
    );
  });

  describe('Criterio 1: Los 3 campos de la especificación son obligatorios', () => {
    it('debe registrar un pago de nómina cuando los 3 campos son válidos', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: 'María Gómez',
        porcentajePago: 75,
        montoExacto: 1800000,
        sedeId: 'sede-1',
      };

      const resultado = await service.create('user-1', 'CLIENTE', dto);

      // Quien llama recibe el dato legible...
      expect(resultado).toBeDefined();
      expect(resultado.nombreTrabajador).toBe('María Gómez');
      expect(resultado.montoExacto).toBe(1800000);

      // ...pero lo que viaja a la base no se puede leer.
      const callData = (
        prisma.pagoNomina.create.mock.calls[0] as [
          { data: Prisma.PagoNominaUncheckedCreateInput },
        ]
      )[0].data;
      expect(callData.nombreTrabajador).not.toBe('María Gómez');
      expect(cifrado.estaCifrado(callData.nombreTrabajador)).toBe(true);
      expect(cifrado.descifrar(callData.nombreTrabajador)).toBe('María Gómez');
      expect(cifrado.descifrarNumero(callData.montoExacto)).toBe(1800000);
      expect(callData.sedeId).toBe('sede-1');
    });

    it('rechaza a quien no es dueño del negocio, aunque trabaje en la sede', async () => {
      // La nomina no es informacion operativa del local: un administrador de
      // sede registra ventas y gastos, pero los sueldos de sus compañeros no
      // son asunto suyo.
      prisma.usuarioNegocio.findUnique.mockResolvedValue(null);

      await expect(
        service.create('admin-de-sede', 'CLIENTE', {
          nombreTrabajador: 'María Gómez',
          porcentajePago: 75,
          montoExacto: 1800000,
          sedeId: 'sede-1',
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.pagoNomina.create).not.toHaveBeenCalled();
    });

    it('el log del registro no lleva ni el nombre ni el monto', async () => {
      // Un log con sueldos deshace el cifrado: los logs se copian, se
      // reenvian y se leen desde sitios donde nadie pidio permiso.
      const escrito: string[] = [];
      jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((mensaje: unknown) => {
          escrito.push(String(mensaje));
        });

      await service.create('user-1', 'CLIENTE', {
        nombreTrabajador: 'María Gómez',
        porcentajePago: 75,
        montoExacto: 1800000,
        sedeId: 'sede-1',
      });

      const todo = escrito.join(' ');
      expect(todo).not.toContain('María');
      expect(todo).not.toContain('1800000');
      // Pero si queda rastro de que algo paso, y donde.
      expect(todo).toContain('sede-1');

      jest.restoreAllMocks();
    });

    it('la plataforma (MASTER) si entra', async () => {
      prisma.usuarioNegocio.findUnique.mockResolvedValue(null);

      await expect(
        service.create('master-1', 'MASTER', {
          nombreTrabajador: 'María Gómez',
          porcentajePago: 75,
          montoExacto: 1800000,
          sedeId: 'sede-1',
        }),
      ).resolves.toBeDefined();
    });

    it('debe rechazar la creación si falta el nombre del trabajador', async () => {
      const dto = {
        porcentajePago: 75,
        montoExacto: 1800000,
        sedeId: 'sede-1',
      } as unknown as CreatePagoNominaDto;

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe rechazar la creación si el nombre del trabajador está compuesto solo de espacios', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: '    ',
        porcentajePago: 75,
        montoExacto: 1800000,
        sedeId: 'sede-1',
      };

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe rechazar la creación si falta el porcentaje de pago', async () => {
      const dto = {
        nombreTrabajador: 'María Gómez',
        montoExacto: 1800000,
        sedeId: 'sede-1',
      } as unknown as CreatePagoNominaDto;

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe rechazar la creación si falta el monto exacto', async () => {
      const dto = {
        nombreTrabajador: 'María Gómez',
        porcentajePago: 75,
        sedeId: 'sede-1',
      } as unknown as CreatePagoNominaDto;

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('Criterio 2: Porcentaje entre 0 y 100; monto > 0', () => {
    it('debe aceptar porcentaje de pago 0 y 100', async () => {
      const dto1: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: 0,
        montoExacto: 500000,
        sedeId: 'sede-1',
      };
      const dto2: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: 100,
        montoExacto: 500000,
        sedeId: 'sede-1',
      };

      await expect(
        service.create('user-1', 'CLIENTE', dto1),
      ).resolves.toBeDefined();
      await expect(
        service.create('user-1', 'CLIENTE', dto2),
      ).resolves.toBeDefined();
    });

    it('debe rechazar porcentaje de pago menor a 0', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: -1,
        montoExacto: 500000,
        sedeId: 'sede-1',
      };

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        'El porcentaje de pago debe ser un número entre 0 y 100',
      );
    });

    it('debe rechazar porcentaje de pago mayor a 100', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: 100.5,
        montoExacto: 500000,
        sedeId: 'sede-1',
      };

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        'El porcentaje de pago debe ser un número entre 0 y 100',
      );
    });

    it('debe rechazar monto exacto igual a 0', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: 50,
        montoExacto: 0,
        sedeId: 'sede-1',
      };

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        'El monto exacto debe ser un número mayor a 0',
      );
    });

    it('debe rechazar monto exacto menor a 0', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: 50,
        montoExacto: -1000,
        sedeId: 'sede-1',
      };

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        'El monto exacto debe ser un número mayor a 0',
      );
    });
  });

  describe('Criterio 3: Consulta de pagos registrados por trabajador', () => {
    it('debe consultar todos los pagos con filtro de sedes visibles', async () => {
      prisma.pagoNomina.findMany.mockResolvedValue([
        filaCifrada('Carlos Pérez', 50, 1_000_000),
      ]);

      const res = await service.findAll('user-1', 'CLIENTE', {
        sedeId: 'sede-1',
      });

      // Sale descifrado y con los montos ya como numeros.
      expect(res[0].nombreTrabajador).toBe('Carlos Pérez');
      expect(res[0].montoExacto).toBe(1_000_000);
      expect(res[0].porcentajePago).toBe(50);
      expect(negociosService.filtroDeSedes).toHaveBeenCalledWith(
        'user-1',
        'CLIENTE',
        'sede-1',
      );
      expect(prisma.pagoNomina.findMany).toHaveBeenCalledWith({
        where: { sedeId: { in: ['sede-1'] } },
        orderBy: { fechaPago: 'desc' },
      });
    });

    it('debe filtrar los pagos por nombre del trabajador', async () => {
      prisma.pagoNomina.findMany.mockResolvedValue([
        filaCifrada('Carlos Pérez', 50, 1_000_000),
        filaCifrada('Ana Torres', 40, 800_000),
      ]);

      const res = await service.findAll('user-1', 'CLIENTE', {
        sedeId: 'sede-1',
        trabajador: 'carlos',
      });

      expect(res).toHaveLength(1);
      expect(res[0].nombreTrabajador).toBe('Carlos Pérez');
    });

    it('el filtro por nombre NO viaja en el WHERE: sobre cifrado no encuentra nada', async () => {
      // Si alguien vuelve a meter el nombre en el WHERE, la consulta deja de
      // devolver resultados y parece que el trabajador no tiene pagos.
      await service.findAll('user-1', 'CLIENTE', {
        sedeId: 'sede-1',
        trabajador: 'Carlos',
      });

      const [{ where }] = prisma.pagoNomina.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect(where.nombreTrabajador).toBeUndefined();
    });

    it('debe permitir consultar directamente mediante findByTrabajador', async () => {
      await service.findByTrabajador(
        'user-1',
        'CLIENTE',
        'Ana Torres',
        'sede-1',
      );

      expect(prisma.pagoNomina.findMany).toHaveBeenCalledWith({
        where: { sedeId: { in: ['sede-1'] } },
        orderBy: { fechaPago: 'desc' },
      });
    });

    it('debe consultar un pago individual por id', async () => {
      prisma.pagoNomina.findUnique.mockResolvedValue(
        filaCifrada('Carlos Pérez', 50, 1_000_000),
      );

      const res = await service.findOne('pago-1', 'user-1', 'CLIENTE');

      expect(res.nombreTrabajador).toBe('Carlos Pérez');
      expect(res.montoExacto).toBe(1_000_000);
    });

    it('un pago de otro negocio no se puede ni mirar', async () => {
      prisma.pagoNomina.findUnique.mockResolvedValue(
        filaCifrada('Carlos Pérez', 50, 1_000_000),
      );
      prisma.usuarioNegocio.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('pago-1', 'ajeno', 'CLIENTE'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('lo heredado en claro se sigue leyendo', async () => {
      // Las filas guardadas antes del cifrado no se pueden convertir en SQL
      // —la clave vive en la aplicacion—, asi que tienen que seguir siendo
      // legibles mientras nadie las toque.
      prisma.pagoNomina.findUnique.mockResolvedValue({
        id: 'pago-viejo',
        nombreTrabajador: 'Carlos Pérez',
        porcentajePago: '50',
        montoExacto: '1000000',
        fechaPago: new Date(),
        sedeId: 'sede-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await service.findOne('pago-viejo', 'user-1', 'CLIENTE');

      expect(res.nombreTrabajador).toBe('Carlos Pérez');
      expect(res.montoExacto).toBe(1_000_000);
    });

    it('debe lanzar NotFoundException si el pago no existe', async () => {
      prisma.pagoNomina.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('pago-inexistente', 'user-1', 'CLIENTE'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
