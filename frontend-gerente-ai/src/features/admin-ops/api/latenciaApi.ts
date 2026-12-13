import { apiClient } from '@/lib/apiClient';

/**
 * La línea base de latencia del canal de WhatsApp.
 *
 * Espejo exacto de `ResumenLatencia` en el backend
 * (`src/modules/whatsapp/latencia/latencia.service.ts`). Si allá cambia la
 * forma, aquí tiene que cambiar: el compilador es la única red que hay en este
 * frontend, y solo avisa si los tipos describen la verdad.
 */

/** Una etapa concreta del recorrido de un mensaje. */
export type Etapa =
  | 'transporte'
  | 'recepcion'
  | 'enrutamiento'
  | 'cuota'
  | 'historial'
  | 'nlu'
  | 'persistencia'
  | 'bitacora'
  | 'envio';

/** Los cuatro grupos que pide el issue. */
export type Grupo = 'recepcion' | 'nlu' | 'bd' | 'envio';

export type Resultado =
  | 'atendido'
  | 'degradado'
  | 'error'
  | 'sin_negocio'
  | 'limitado'
  | 'duplicado';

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
  /** true = compara relojes de dos máquinas distintas. Ver ETAPAS_EXTERNAS. */
  externa: boolean;
}

export interface ResumenLatencia {
  desde: string | null;
  hasta: string | null;
  ventana: { maximoMuestras: number };
  mensajes: number;
  mensajesCompletos: number;
  clasificacion: Record<Resultado, number>;
  total: Percentiles | null;
  grupos: Partial<Record<Grupo, Percentiles>>;
  etapas: EtapaMedida[];
}

/**
 * Orden del recorrido, no de magnitud.
 *
 * El backend ya devuelve las etapas ordenadas, pero esta lista queda aquí para
 * que el panel no dependa de ese detalle: si llegaran al azar, el tablero las
 * sigue pintando en el orden en que ocurren. Ordenarlas por tiempo sería
 * perder la información más útil que tienen, que es la secuencia.
 */
export const ORDEN_DE_ETAPAS: readonly Etapa[] = [
  'transporte',
  'recepcion',
  'enrutamiento',
  'cuota',
  'historial',
  'nlu',
  'persistencia',
  'bitacora',
  'envio',
];

/** Cómo se llama cada etapa para una persona. */
export const NOMBRE_DE_ETAPA: Record<Etapa, string> = {
  transporte: 'Transporte',
  recepcion: 'Recepción',
  enrutamiento: 'Enrutamiento',
  cuota: 'Cuota del plan',
  historial: 'Historial',
  nlu: 'Modelo (NLU)',
  persistencia: 'Registro',
  bitacora: 'Bitácora',
  envio: 'Envío',
};

/** Qué hace cada etapa, para el tooltip. */
export const DETALLE_DE_ETAPA: Record<Etapa, string> = {
  transporte:
    'Desde que el webhook llega al workflow hasta que la petición entra al backend.',
  recepcion: 'Validación, deduplicación y límite por remitente. Sin consultas.',
  enrutamiento: 'Resolver el teléfono del remitente a una sede.',
  cuota: 'Reservar el mensaje contra la cuota del plan.',
  historial: 'Leer los turnos anteriores y el mensaje citado.',
  nlu: 'Todo lo que se espera al modelo, reintentos incluidos.',
  persistencia: 'Lo que el cerebro hace con la intención: registrar, consultar.',
  bitacora: 'Guardar el par pregunta/respuesta en el historial.',
  envio: 'Desde que se devuelve la respuesta hasta que el workflow confirma el envío.',
};

export const NOMBRE_DE_GRUPO: Record<Grupo, string> = {
  recepcion: 'Recepción',
  nlu: 'Modelo',
  bd: 'Base de datos',
  envio: 'Envío',
};

/**
 * Un color por grupo, validado para daltonismo en claro y en oscuro.
 *
 * Son los mismos valores en los dos temas a propósito: pasaron las seis
 * comprobaciones contra las dos superficies (#FFFFFF y #0F172A), así que no
 * hace falta una segunda paleta que mantener en sincronía.
 */
export const COLOR_DE_GRUPO: Record<Grupo, string> = {
  recepcion: '#0ea5e9',
  nlu: '#8b5cf6',
  bd: '#10b981',
  envio: '#d97706',
};

export const NOMBRE_DE_RESULTADO: Record<Resultado, string> = {
  atendido: 'Atendidos',
  degradado: 'Degradados',
  error: 'Con error',
  sin_negocio: 'Sin negocio',
  limitado: 'Limitados',
  duplicado: 'Duplicados',
};

export const latenciaApi = {
  /**
   * Trae la línea base. Solo responde a una sesión MASTER; con cualquier otra
   * el backend devuelve 403 y `apiClient` lo convierte en un `ApiError`.
   */
  async resumen(): Promise<ResumenLatencia> {
    return apiClient<ResumenLatencia>('/ai/metricas/latencia');
  },
};

/**
 * Milisegundos dichos como los diría una persona.
 *
 * Por debajo de un segundo, el número entero: "840 ms". A partir de ahí,
 * segundos con un decimal: "2.1 s". Un tablero de rendimiento se lee de un
 * vistazo, y "2140 ms" obliga a contar ceros.
 */
export function ms(valor: number): string {
  if (!Number.isFinite(valor)) return '—';
  if (valor < 1000) return `${Math.round(valor)} ms`;
  return `${(valor / 1000).toFixed(1)} s`;
}
