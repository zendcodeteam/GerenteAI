import { Cronometro } from './cronometro';

/**
 * El cronometro es la base de toda la linea base: si mide mal, el tablero
 * entero miente con cara de dato. Estas pruebas cubren sobre todo lo que
 * podria ensuciar un percentil —negativos, etapas fantasma, totales que no
 * cuadran con sus partes— porque una sola muestra absurda arruina el p99.
 */

/** Reloj con marcas fijas: devuelve una por llamada, en orden. */
function reloj(...marcas: number[]) {
  let i = 0;
  return () => marcas[Math.min(i++, marcas.length - 1)];
}

describe('Cronometro', () => {
  it('cada etapa dura lo que hay entre dos vueltas', () => {
    const cron = new Cronometro(reloj(0, 100, 350, 400));

    cron.vuelta('recepcion');
    cron.vuelta('enrutamiento');
    const medicion = cron.cerrar('bitacora');

    expect(medicion.etapas).toEqual({
      recepcion: 100,
      enrutamiento: 250,
      bitacora: 50,
    });
  });

  it('el total es la suma de las etapas, siempre', () => {
    const cron = new Cronometro(reloj(0, 7, 23, 31, 90));

    cron.vuelta('recepcion');
    cron.vuelta('enrutamiento');
    cron.vuelta('historial');
    const medicion = cron.cerrar('persistencia');

    const suma = Object.values(medicion.etapas).reduce((a, b) => a + b, 0);
    expect(medicion.totalMs).toBe(suma);
    expect(medicion.totalMs).toBe(90);
  });

  // Un duplicado o un numero desconocido salen del flujo antes de tocar la
  // base de datos. Anotarles "0 ms de enrutamiento" meteria muestras de una
  // etapa que no ocurrio y bajaria artificialmente ese percentil.
  it('las etapas que no se recorrieron no aparecen', () => {
    const cron = new Cronometro(reloj(0, 3));

    const medicion = cron.cerrar('recepcion');

    expect(medicion.etapas).toEqual({ recepcion: 3 });
    expect(medicion.etapas.enrutamiento).toBeUndefined();
    expect('nlu' in medicion.etapas).toBe(false);
  });

  it('dos vueltas con el mismo nombre se suman', () => {
    const cron = new Cronometro(reloj(0, 10, 15, 40, 45));

    cron.vuelta('historial');
    cron.vuelta('nlu');
    cron.vuelta('historial');
    const medicion = cron.cerrar('bitacora');

    expect(medicion.etapas.historial).toBe(10 + 25);
  });

  describe('descontar: separar la IA de lo que se escribe despues', () => {
    it('mueve el tiempo del modelo sin cambiar el total', () => {
      const cron = new Cronometro(reloj(0, 50, 1_250));

      cron.vuelta('recepcion');
      cron.vuelta('persistencia'); // el bloque completo: IA + escritura
      cron.descontar('persistencia', 'nlu', 900);
      const medicion = cron.cerrar('bitacora');

      expect(medicion.etapas.nlu).toBe(900);
      expect(medicion.etapas.persistencia).toBe(300);
      expect(medicion.totalMs).toBe(1_250);
    });

    it('no deja etapas en negativo si el modelo reporta mas de lo medido', () => {
      const cron = new Cronometro(reloj(0, 200));

      cron.vuelta('persistencia');
      cron.descontar('persistencia', 'nlu', 5_000);
      const medicion = cron.cerrar('bitacora');

      expect(medicion.etapas.persistencia).toBe(0);
      expect(medicion.etapas.nlu).toBe(200);
      expect(medicion.totalMs).toBe(200);
    });

    it('descontar de una etapa que no existe no inventa tiempo', () => {
      const cron = new Cronometro(reloj(0, 10));

      cron.descontar('persistencia', 'nlu', 900);
      const medicion = cron.cerrar('recepcion');

      expect(medicion.etapas.nlu).toBe(0);
      expect(medicion.totalMs).toBe(10);
    });
  });

  // Por esto se usa performance.now() y no Date.now(): si el reloj retrocede
  // (un ajuste de NTP), la etapa sale negativa y contamina la ventana.
  it('un reloj que retrocede no produce etapas negativas', () => {
    const cron = new Cronometro(reloj(1_000, 900, 950));

    cron.vuelta('recepcion');
    const medicion = cron.cerrar('enrutamiento');

    expect(medicion.etapas.recepcion).toBe(0);
    expect(medicion.totalMs).toBeGreaterThanOrEqual(0);
  });

  it('redondea a milisegundos enteros', () => {
    const cron = new Cronometro(reloj(0, 10.4, 20.9));

    cron.vuelta('recepcion');
    const medicion = cron.cerrar('enrutamiento');

    expect(medicion.etapas.recepcion).toBe(10);
    expect(Number.isInteger(medicion.totalMs)).toBe(true);
  });

  it('con el reloj real mide algo coherente', () => {
    const cron = new Cronometro();

    cron.vuelta('recepcion');
    const medicion = cron.cerrar('bitacora');

    expect(medicion.totalMs).toBeGreaterThanOrEqual(0);
    expect(medicion.totalMs).toBeLessThan(1_000);
    expect(Object.keys(medicion.etapas).sort()).toEqual([
      'bitacora',
      'recepcion',
    ]);
  });
});
