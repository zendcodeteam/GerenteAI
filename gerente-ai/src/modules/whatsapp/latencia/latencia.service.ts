import { Injectable, Logger } from '@nestjs/common';

import type { Medicion } from './cronometro';
import {
  ETAPAS_EXTERNAS,
  GRUPO_DE_ETAPA,
  ORDEN_DE_ETAPAS,
  type Etapa,
  type Grupo,
} from './etapas';

/** Como termino un mensaje. Sirve para leer los percentiles con criterio. */
export type Resultado =
  /** Recorrio todo el camino: modelo, escritura y respuesta. */
  | 'atendido'
  /** La IA fallo y se respondio el texto degradado. */
  | 'degradado'
  /** El backend fallo y el workflow recibio un error: nadie respondio. */
  | 'error'
  /** Numero sin negocio asociado: no se llamo al modelo. */
  | 'sin_negocio'
  /** Supero su limite de mensajes: no se proceso. */
  | 'limitado'
  /** Reintento de un mensaje ya atendido. */
  | 'duplicado';

const RESULTADOS: readonly Resultado[] = [
  'atendido',
  'degradado',
  'error',
  'sin_negocio',
  'limitado',
  'duplicado',
];

const GRUPOS: readonly Grupo[] = ['recepcion', 'nlu', 'bd', 'envio'];

/**
 * Los resultados que NO entran en la ventana de muestras.
 *
 * Un duplicado devuelve una respuesta ya calculada y un limitado no hace nada:
 * los dos contestan en microsegundos. Meterlos bajaria los percentiles sin que
 * el sistema haya mejorado en nada, que es la peor forma de mentir con datos.
 * Se cuentan aparte, porque saber cuantos hay si importa.
 */
const NO_SON_TRABAJO: ReadonlySet<Resultado> = new Set<Resultado>([
  'duplicado',
  'limitado',
]);

export interface Percentiles {
  muestras: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface EtapaMedida extends Percentiles {
  etapa: Etapa;
  grupo: Grupo;
  /** true = compara relojes de dos maquinas; ver ETAPAS_EXTERNAS. */
  externa: boolean;
}

export interface ResumenLatencia {
  /** Momento de la muestra mas antigua que queda en la ventana. */
  desde: string | null;
  hasta: string | null;
  ventana: { maximoMuestras: number };
  /** Mensajes que aportaron muestras (sin duplicados ni limitados). */
  mensajes: number;
  /** Las muestras que respaldan `total`: llegaron al modelo y se atendieron. */
  mensajesCompletos: number;
  /** Desde que arranco el proceso, no solo los de la ventana. */
  clasificacion: Record<Resultado, number>;
  /**
   * Extremo a extremo dentro del backend, solo de los mensajes completos.
   *
   * Se excluyen los caminos cortos a proposito: un numero desconocido se
   * responde en 40 ms y mezclarlo con un mensaje que llama al modelo deja un
   * p50 que no le ocurre a nadie.
   */
  total: Percentiles | null;
  grupos: Partial<Record<Grupo, Percentiles>>;
  etapas: EtapaMedida[];
}

/**
 * Linea base de latencia del canal de WhatsApp.
 *
 * Mantiene las ultimas N muestras de cada etapa y calcula p50/p95/p99. Son
 * percentiles y no promedios porque el promedio esconde justo lo que importa:
 * con 95 mensajes en 2 s y 5 en 40 s, el promedio dice "3,9 s" y suena bien,
 * cuando en realidad hay cinco personas convencidas de que el bot no funciona.
 *
 * ALCANCE: memoria del proceso, igual que MessageDedupeService y
 * LimitePorRemitenteService. Se reinicia con cada despliegue, y para una linea
 * base esta bien: la ventana se mide y se reporta. El rastro durable es la
 * linea de log que escribe WhatsappInterpretService por mensaje; si alguna vez
 * se quiere historico consultable, hace falta una tabla (eso pasa por quien
 * administra el esquema).
 */
@Injectable()
export class LatenciaService {
  private readonly logger = new Logger(LatenciaService.name);

  /** Muestras por clave: una etapa, un grupo ("grupo:bd") o "total". */
  private readonly series = new Map<string, number[]>();

  /**
   * Tope de muestras por serie. 1.000 da percentiles estables —el p99 se
   * apoya en 10 muestras— y ocupa unos 8 KB por serie.
   */
  private readonly maxMuestras = 1_000;

  /** Cuando llego cada mensaje, para poder decir que periodo cubre la ventana. */
  private readonly marcas: number[] = [];

  private readonly conteo: Record<Resultado, number> = {
    atendido: 0,
    degradado: 0,
    error: 0,
    sin_negocio: 0,
    limitado: 0,
    duplicado: 0,
  };

  /**
   * Respuestas entregadas que esperan su confirmacion de envio.
   *
   * La clave es el id del mensaje de Luka, lo unico que el workflow devuelve
   * en POST /ai/interpret/enviado.
   */
  private readonly entregadas = new Map<string, number>();
  private readonly ttlEntregaMs = 15 * 60 * 1_000;
  /** Tope de memoria: el workflow puede no confirmar nunca un envio. */
  private readonly maxEntregas = 10_000;

  /**
   * Anota el desglose de un mensaje.
   *
   * Nunca lanza: lo llama el camino critico de un mensaje de WhatsApp y una
   * metrica no puede dejar a nadie sin respuesta. Si algo sale mal, queda en
   * el log y se sigue.
   */
  registrar(
    medicion: Medicion,
    resultado: Resultado,
    transporteMs?: number,
  ): void {
    try {
      this.conteo[resultado] = (this.conteo[resultado] ?? 0) + 1;

      if (NO_SON_TRABAJO.has(resultado)) return;

      if (typeof transporteMs === 'number') {
        this.anotar('transporte', transporteMs);
      }

      this.marcas.push(Date.now());
      this.acotar(this.marcas);

      // "Completo" son las dos cosas a la vez: que se atendiera de verdad y
      // que pasara por el modelo. Un mensaje degradado paso por el modelo pero
      // el usuario no recibio lo que pidio, y uno que se corto por plan se
      // atendio sin llamar al modelo: ninguno de los dos representa la
      // latencia de un mensaje que funciono, que es lo que mide `total`.
      const completo =
        resultado === 'atendido' && medicion.etapas.nlu !== undefined;

      const porGrupo = new Map<Grupo, number>();

      for (const [clave, ms] of Object.entries(medicion.etapas)) {
        const etapa = clave as Etapa;
        if (typeof ms !== 'number') continue;

        this.anotar(etapa, ms);

        if (completo && !ETAPAS_EXTERNAS.has(etapa)) {
          const grupo = GRUPO_DE_ETAPA[etapa];
          porGrupo.set(grupo, (porGrupo.get(grupo) ?? 0) + ms);
        }
      }

      // Los grupos y el total se suman POR MENSAJE y luego se percentilan. Al
      // reves —sumar el p95 de cada etapa— da un numero que no le pasa a
      // ningun mensaje real: los percentiles no se suman.
      if (completo) {
        for (const [grupo, ms] of porGrupo) this.anotar(`grupo:${grupo}`, ms);
        this.anotar('total', medicion.totalMs);
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo registrar la latencia: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Deja constancia de que la respuesta salio del backend, para poder medir
   * despues cuanto tardo el envio.
   */
  respuestaEntregada(mensajeId: string | null): void {
    if (!mensajeId) return;

    if (this.entregadas.size >= this.maxEntregas) this.barrerEntregas();

    this.entregadas.set(mensajeId, performance.now());
  }

  /**
   * El workflow confirmo el envio: cierra la etapa `envio`.
   *
   * Devuelve false cuando no hay con que comparar —reinicio del proceso entre
   * una peticion y la otra, o confirmacion repetida—, y en ese caso no se
   * anota nada: es mejor una muestra menos que una inventada.
   */
  envioConfirmado(mensajeId: string): boolean {
    const entregadaEn = this.entregadas.get(mensajeId);
    if (entregadaEn === undefined) return false;

    this.entregadas.delete(mensajeId);
    this.anotar(
      'envio',
      Math.max(0, Math.round(performance.now() - entregadaEn)),
    );
    return true;
  }

  /** La linea base: lo que consume el tablero. */
  resumen(): ResumenLatencia {
    const etapas: EtapaMedida[] = [];

    for (const etapa of ORDEN_DE_ETAPAS) {
      const muestras = this.series.get(etapa);
      if (!muestras?.length) continue;

      etapas.push({
        etapa,
        grupo: GRUPO_DE_ETAPA[etapa],
        externa: ETAPAS_EXTERNAS.has(etapa),
        ...percentiles(muestras),
      });
    }

    const grupos: Partial<Record<Grupo, Percentiles>> = {};
    for (const grupo of GRUPOS) {
      // El grupo "envio" es su propia etapa: no se suma con nada.
      const muestras =
        grupo === 'envio'
          ? this.series.get('envio')
          : this.series.get(`grupo:${grupo}`);

      if (muestras?.length) grupos[grupo] = percentiles(muestras);
    }

    const total = this.series.get('total');

    return {
      desde: this.marcas.length ? new Date(this.marcas[0]).toISOString() : null,
      hasta: this.marcas.length
        ? new Date(this.marcas[this.marcas.length - 1]).toISOString()
        : null,
      ventana: { maximoMuestras: this.maxMuestras },
      mensajes: this.marcas.length,
      // Sale de la propia serie y no de un contador: la ventana se acota a
      // 1.000 y un acumulado acabaria diciendo "1.500 completos de 1.000".
      mensajesCompletos: total?.length ?? 0,
      clasificacion: Object.fromEntries(
        RESULTADOS.map((resultado) => [resultado, this.conteo[resultado]]),
      ) as Record<Resultado, number>,
      total: total?.length ? percentiles(total) : null,
      grupos,
      etapas,
    };
  }

  // ------------------------------------------------------------------ interno

  private anotar(clave: string, ms: number): void {
    // Una etapa negativa solo puede venir de un desfase de relojes, y una sola
    // muestra absurda mueve el p99 de toda la ventana.
    if (!Number.isFinite(ms) || ms < 0) return;

    const serie = this.series.get(clave) ?? [];
    serie.push(ms);
    this.acotar(serie);
    this.series.set(clave, serie);
  }

  private acotar(serie: number[]): void {
    if (serie.length > this.maxMuestras) {
      serie.splice(0, serie.length - this.maxMuestras);
    }
  }

  private barrerEntregas(): void {
    const limite = performance.now() - this.ttlEntregaMs;

    for (const [id, at] of this.entregadas) {
      if (at < limite) this.entregadas.delete(id);
    }

    // Si ninguna vencio (una rafaga sin confirmaciones), se sueltan las mas
    // viejas: perder muestras de envio es preferible a crecer sin tope.
    if (this.entregadas.size >= this.maxEntregas) {
      const sobran = this.entregadas.size - Math.floor(this.maxEntregas / 2);
      let i = 0;

      for (const id of this.entregadas.keys()) {
        if (i++ >= sobran) break;
        this.entregadas.delete(id);
      }
    }
  }
}

/**
 * Percentiles por rango mas cercano (nearest-rank), sin interpolar.
 *
 * Interpolar inventaria una latencia que ningun mensaje tuvo. Asi, el p95 es
 * siempre un valor que alguien de verdad espero.
 */
export function percentiles(muestras: readonly number[]): Percentiles {
  const ordenados = [...muestras].sort((a, b) => a - b);

  return {
    muestras: ordenados.length,
    p50: percentil(ordenados, 0.5),
    p95: percentil(ordenados, 0.95),
    p99: percentil(ordenados, 0.99),
    max: ordenados[ordenados.length - 1] ?? 0,
  };
}

function percentil(ordenados: readonly number[], q: number): number {
  if (!ordenados.length) return 0;

  const indice = Math.ceil(q * ordenados.length) - 1;
  return ordenados[Math.min(Math.max(indice, 0), ordenados.length - 1)];
}
