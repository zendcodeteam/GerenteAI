/**
 * Las etapas por las que pasa un mensaje de WhatsApp, y en que grupo cae cada
 * una.
 *
 * El issue pide el desglose en cuatro grupos —recepcion, NLU/LLM, base de
 * datos y envio— pero medir con esa granularidad no sirve para arreglar nada:
 * "base de datos: 900 ms" no dice si el problema es resolver el telefono,
 * reservar la cuota o leer el historial. Asi que se mide fino y se reporta
 * agrupado; el detalle queda disponible para quien tenga que optimizar.
 */

/** Una etapa concreta del recorrido. */
export type Etapa =
  /**
   * Desde que el webhook llega al workflow hasta que la peticion entra aqui.
   * Es de las EXTERNAS: la calcula el backend con la marca que le manda el
   * workflow, y solo si se la manda.
   */
  | 'transporte'
  /** Validacion del DTO, deduplicacion y limite por remitente. Sin I/O. */
  | 'recepcion'
  /** Resolver el remitente a una sede. */
  | 'enrutamiento'
  /** Reservar el mensaje contra la cuota del plan. */
  | 'cuota'
  /** Leer los turnos anteriores y el mensaje citado. */
  | 'historial'
  /** La llamada al modelo. La mide el proveedor, no el cronometro. */
  | 'nlu'
  /** Lo que el cerebro financiero hace con la intencion: registrar, consultar. */
  | 'persistencia'
  /** Guardar el par pregunta/respuesta en el historial. */
  | 'bitacora'
  /**
   * Desde que se devuelve la respuesta hasta que el workflow confirma que la
   * envio. Tambien EXTERNA: sale de `POST /ai/interpret/enviado`, que llega en
   * otra peticion.
   */
  | 'envio';

/** Los cuatro grupos que pide el issue. */
export type Grupo = 'recepcion' | 'nlu' | 'bd' | 'envio';

export const GRUPO_DE_ETAPA: Record<Etapa, Grupo> = {
  transporte: 'recepcion',
  recepcion: 'recepcion',
  enrutamiento: 'bd',
  cuota: 'bd',
  historial: 'bd',
  nlu: 'nlu',
  persistencia: 'bd',
  bitacora: 'bd',
  envio: 'envio',
};

/**
 * Las dos etapas que NO mide el cronometro porque ocurren fuera del backend.
 *
 * Se reportan por separado y quedan fuera del total y de los grupos, por una
 * razon concreta: las dos comparan relojes de maquinas distintas (el del
 * workflow y el nuestro, o dos peticiones HTTP separadas), asi que arrastran
 * el desfase entre ambos. Mezclarlas en el total volveria sospechoso un
 * numero que hoy es exacto.
 */
export const ETAPAS_EXTERNAS: ReadonlySet<Etapa> = new Set<Etapa>([
  'transporte',
  'envio',
]);

/** Orden del recorrido, para que el tablero no liste las etapas al azar. */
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
