import type { Etapa } from './etapas';

/** El desglose de un mensaje, en milisegundos. */
export interface Medicion {
  /** Suma de las etapas medidas. */
  totalMs: number;
  /**
   * Solo las etapas por las que el mensaje paso de verdad.
   *
   * Es parcial a proposito: un duplicado, un remitente desconocido o uno que
   * supero su limite salen del flujo temprano y nunca tocan la base de datos.
   * Anotarles un cero mentiria en los percentiles, porque meteria muestras de
   * "0 ms de enrutamiento" en una etapa que ni se ejecuto.
   */
  etapas: Partial<Record<Etapa, number>>;
}

/**
 * Cronometro de un mensaje: cierra una etapa y abre la siguiente.
 *
 * Usa `performance.now()` y no `Date.now()`. No es purismo: `Date.now()` es la
 * hora de la pared y la puede mover el NTP del servidor en cualquier momento.
 * Si eso ocurre en mitad de una medicion, la etapa sale negativa o con un
 * salto de segundos, y una sola muestra absurda arruina el p99 de toda la
 * ventana. `performance.now()` es monotono: nunca retrocede.
 *
 * No es un provider de Nest: se crea uno por mensaje, y un singleton
 * compartido entre peticiones simultaneas mezclaria las mediciones.
 */
export class Cronometro {
  private readonly etapas = new Map<Etapa, number>();
  private readonly inicio: number;
  private ultimaMarca: number;

  /** El reloj se inyecta para poder probar sin esperar en tiempo real. */
  constructor(private readonly reloj: () => number = () => performance.now()) {
    this.inicio = this.reloj();
    this.ultimaMarca = this.inicio;
  }

  /**
   * Cierra la etapa en curso con este nombre y arranca la siguiente.
   * Devuelve lo que duro, que a veces el que llama necesita.
   *
   * Dos vueltas con el mismo nombre se suman: hay caminos que vuelven a tocar
   * la base de datos, y lo que interesa es el total de esa etapa.
   */
  vuelta(etapa: Etapa): number {
    const ahora = this.reloj();
    // El reloj es monotono, pero un reloj inyectado en pruebas no tiene por
    // que serlo, y una etapa negativa envenenaria el resto del calculo.
    const transcurrido = Math.max(0, ahora - this.ultimaMarca);

    this.ultimaMarca = ahora;
    this.etapas.set(etapa, (this.etapas.get(etapa) ?? 0) + transcurrido);

    return transcurrido;
  }

  /**
   * Mueve tiempo de una etapa a otra.
   *
   * Existe por la llamada al modelo: desde aqui solo se ve el bloque completo
   * del cerebro financiero, que es la llamada a la IA MAS lo que se escribe
   * despues. El unico que sabe cuanto tardo el modelo es el proveedor, que lo
   * reporta aparte. Con esto se le resta a `persistencia` lo que en realidad
   * fue `nlu`, sin que el total cambie.
   *
   * Nunca deja una etapa en negativo: si lo que se reporta es mayor que el
   * bloque medido (dos llamadas al modelo en el mismo mensaje, por ejemplo),
   * se mueve lo que habia y se para ahi.
   */
  descontar(de: Etapa, a: Etapa, ms: number): void {
    const disponible = this.etapas.get(de) ?? 0;
    const movido = Math.min(Math.max(0, ms), disponible);

    this.etapas.set(de, disponible - movido);
    this.etapas.set(a, (this.etapas.get(a) ?? 0) + movido);
  }

  /**
   * Cierra la ultima etapa y entrega el desglose.
   *
   * El total es la SUMA de las etapas, no la hora de la pared: asi el desglose
   * cuadra siempre. Un total que no cuadra con sus partes es lo primero que
   * hace desconfiar de un tablero, y con razon.
   */
  cerrar(etapaFinal: Etapa): Medicion {
    this.vuelta(etapaFinal);

    const etapas: Partial<Record<Etapa, number>> = {};
    let totalMs = 0;

    for (const [etapa, ms] of this.etapas) {
      const redondeado = Math.round(ms);
      etapas[etapa] = redondeado;
      totalMs += redondeado;
    }

    return { totalMs, etapas };
  }
}
