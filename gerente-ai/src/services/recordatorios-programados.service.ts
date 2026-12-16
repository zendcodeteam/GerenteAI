import { Injectable, Logger } from '@nestjs/common';
import {
  EstadoRecordatorio,
  Prisma,
  TipoRecordatorio,
  type RecordatorioProgramado,
} from '@prisma/client';

import { PrismaService } from './prisma.service';
import { inicioDelDia } from '../modules/finance-ai/domain/dia-colombia';

/**
 * Motor de recordatorios programados.
 *
 * Es la pieza compartida que usan los avisos de fiados y los de cuentas por
 * pagar: ellos deciden A QUIEN se le escribe y QUE dice el mensaje; este
 * servicio se ocupa de lo que los dos necesitaban por igual y cada uno estaba
 * resolviendo a su manera —cuando sale, que no salga dos veces, y que hacer
 * cuando el envio falla—.
 *
 * QUIEN ENVIA. No este servicio. El backend no habla con Meta: quien manda los
 * mensajes es n8n, que tiene el token. El motor decide que toca mandar y lleva
 * la cuenta; n8n pide lo pendiente, lo envia y reporta como le fue. Por eso un
 * recordatorio no se marca como enviado al entregarlo, sino cuando n8n
 * confirma: marcarlo antes es justo lo que hacia que un fallo de envio
 * desapareciera sin dejar rastro.
 */

/** Lo que hace falta para programar un aviso. */
export interface RecordatorioNuevo {
  tipo: TipoRecordatorio;
  /** El id de aquello que se recuerda: la venta fiada, la cuenta por pagar. */
  referenciaId: string;
  sedeId: string;
  destinatario: string;
  mensaje: string;
  /** Dia colombiano en que debe salir, `YYYY-MM-DD`. */
  fecha: string;
  /** Hora de Bogota, 0 a 23. Por defecto las 8 de la mañana. */
  hora?: number;
}

export interface ResultadoDeProgramacion {
  /** false = ya habia uno para ese mismo asunto y no se toco nada. */
  programado: boolean;
  recordatorio: RecordatorioProgramado;
}

/**
 * Cuantas veces se reintenta un envio antes de rendirse.
 *
 * Tres es suficiente para cubrir lo que falla de verdad —una caida de Meta, un
 * timeout, n8n reiniciandose— sin insistir eternamente con un telefono que ya
 * no existe. A la cuarta, el aviso queda en FALLIDO y alguien tiene que
 * mirarlo.
 */
export const MAX_INTENTOS = 3;

/**
 * Cuanto espera un aviso antes de volver a intentarse.
 *
 * Crece con cada intento (5 min, 15 min, 45 min). Si lo que fallo fue una
 * caida pasajera, el primer reintento ya la salva; si es algo de fondo, los
 * siguientes no van a arreglarlo y mas vale no castigar la cola con ellos.
 */
const ESPERA_POR_INTENTO_MS = [5, 15, 45].map((min) => min * 60_000);

/** Las 8 de la mañana, hora de Bogota: ni muy temprano ni a mitad del dia. */
const HORA_POR_DEFECTO = 8;

@Injectable()
export class RecordatoriosProgramadosService {
  private readonly logger = new Logger(RecordatoriosProgramadosService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Deja un aviso programado para una fecha.
   *
   * Es idempotente a proposito: llamarlo dos veces con el mismo tipo y la
   * misma referencia NO crea un segundo aviso. La garantia no es del codigo
   * sino del indice unico de la tabla, que es lo unico que aguanta dos
   * procesos programando a la vez.
   */
  async programar(nuevo: RecordatorioNuevo): Promise<ResultadoDeProgramacion> {
    const programadoPara = this.instanteDeSalida(nuevo.fecha, nuevo.hora);

    try {
      const recordatorio = await this.prisma.recordatorioProgramado.create({
        data: {
          tipo: nuevo.tipo,
          referenciaId: nuevo.referenciaId,
          sedeId: nuevo.sedeId,
          destinatario: nuevo.destinatario,
          mensaje: nuevo.mensaje,
          programadoPara,
        },
      });

      return { programado: true, recordatorio };
    } catch (error) {
      if (!esViolacionDeUnico(error)) throw error;

      // Ya existia. Se devuelve el que hay en vez de fallar: para quien
      // programa, "ya estaba programado" no es un error, es el mismo
      // resultado.
      const existente =
        await this.prisma.recordatorioProgramado.findUniqueOrThrow({
          where: {
            tipo_referenciaId: {
              tipo: nuevo.tipo,
              referenciaId: nuevo.referenciaId,
            },
          },
        });

      return { programado: false, recordatorio: existente };
    }
  }

  /**
   * Los avisos que ya toca mandar.
   *
   * Entran los que llegaron a su hora y siguen pendientes, incluidos los que
   * fallaron y ya cumplieron su espera. No se filtra por "los de hoy" sino por
   * "los que ya vencieron y nadie ha logrado enviar": asi un motor que estuvo
   * caido dos dias recupera lo atrasado en cuanto vuelve, en vez de perderlo.
   */
  async pendientes(
    ahora = new Date(),
    limite = 100,
  ): Promise<RecordatorioProgramado[]> {
    const candidatos = await this.prisma.recordatorioProgramado.findMany({
      where: {
        estado: EstadoRecordatorio.PENDIENTE,
        programadoPara: { lte: ahora },
        intentos: { lt: MAX_INTENTOS },
      },
      orderBy: { programadoPara: 'asc' },
      take: limite,
    });

    return candidatos.filter((fila) => this.yaPuedeReintentarse(fila, ahora));
  }

  /** n8n confirma que el mensaje salio. */
  async marcarEnviado(
    id: string,
    wamid?: string | null,
    ahora = new Date(),
  ): Promise<RecordatorioProgramado> {
    return this.prisma.recordatorioProgramado.update({
      where: { id },
      data: {
        estado: EstadoRecordatorio.ENVIADO,
        enviadoEl: ahora,
        wamid: wamid ?? null,
        ultimoError: null,
      },
    });
  }

  /**
   * n8n reporta que el envio fallo.
   *
   * Se suma un intento y se guarda el motivo. Mientras queden intentos el
   * aviso sigue PENDIENTE y volvera a salir en una proxima pasada; al agotarse
   * pasa a FALLIDO y deja de intentarse, porque reintentar sin limite contra
   * un numero que ya no existe solo llena la cola.
   */
  async marcarFallido(
    id: string,
    motivo: string,
  ): Promise<RecordatorioProgramado> {
    const actual = await this.prisma.recordatorioProgramado.findUniqueOrThrow({
      where: { id },
    });

    const intentos = actual.intentos + 1;
    const agotado = intentos >= MAX_INTENTOS;

    if (agotado) {
      this.logger.warn(
        `Recordatorio ${id} (${actual.tipo}) agoto sus ${MAX_INTENTOS} intentos: ${motivo}`,
      );
    }

    return this.prisma.recordatorioProgramado.update({
      where: { id },
      data: {
        intentos,
        ultimoError: motivo.slice(0, 500),
        estado: agotado
          ? EstadoRecordatorio.FALLIDO
          : EstadoRecordatorio.PENDIENTE,
      },
    });
  }

  /**
   * El aviso ya no tiene sentido: el fiado se cobro, la cuenta se pago.
   *
   * Cancelar en vez de borrar deja constancia de que se programo y por que no
   * salio. Y solo toca lo que sigue pendiente: lo que ya se envio no se puede
   * "descancelar", y pisarlo borraria la unica prueba de que el cliente
   * recibio el mensaje.
   */
  async cancelar(
    tipo: TipoRecordatorio,
    referenciaId: string,
  ): Promise<boolean> {
    const { count } = await this.prisma.recordatorioProgramado.updateMany({
      where: {
        tipo,
        referenciaId,
        estado: EstadoRecordatorio.PENDIENTE,
      },
      data: { estado: EstadoRecordatorio.CANCELADO },
    });

    return count > 0;
  }

  /**
   * En que instante exacto sale un aviso de tal dia a tal hora.
   *
   * La fecha se interpreta SIEMPRE en hora de Bogota. Sin esto, un aviso
   * programado para "el 20 a las 8" saldria a las 8 del contenedor: en Render,
   * que corre en UTC, serian las 3 de la mañana en Colombia.
   */
  private instanteDeSalida(fecha: string, hora = HORA_POR_DEFECTO): Date {
    const horaValida = Number.isInteger(hora) && hora >= 0 && hora <= 23;
    const aUsar = horaValida ? hora : HORA_POR_DEFECTO;

    return new Date(inicioDelDia(fecha).getTime() + aUsar * 3_600_000);
  }

  /** ¿Ya paso la espera que le toca a este intento? */
  private yaPuedeReintentarse(
    recordatorio: RecordatorioProgramado,
    ahora: Date,
  ): boolean {
    if (recordatorio.intentos === 0) return true;

    const espera =
      ESPERA_POR_INTENTO_MS[recordatorio.intentos - 1] ??
      ESPERA_POR_INTENTO_MS[ESPERA_POR_INTENTO_MS.length - 1];

    return ahora.getTime() - recordatorio.updatedAt.getTime() >= espera;
  }
}

/** El error de Prisma cuando ya existe una fila con esa clave unica. */
function esViolacionDeUnico(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
