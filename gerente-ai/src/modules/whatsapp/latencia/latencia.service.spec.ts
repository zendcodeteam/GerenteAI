import type { Medicion } from './cronometro';
import { LatenciaService, percentiles } from './latencia.service';

/**
 * El tablero de la linea base se va a usar para decidir que optimizar, asi que
 * lo que importa de estas pruebas no es que "el codigo corra": es que los
 * numeros no mientan. Las trampas clasicas de una metrica de latencia son
 * sumar percentiles, meter en la ventana respuestas que no hicieron trabajo, y
 * dejar pasar muestras imposibles de un reloj desfasado. Eso es lo que se
 * verifica aqui.
 */

/** Una medicion como la que entrega el cronometro al cerrar un mensaje. */
function medicion(etapas: Medicion['etapas']): Medicion {
  const totalMs = Object.values(etapas).reduce(
    (suma, ms) => suma + (ms ?? 0),
    0,
  );
  return { totalMs, etapas };
}

/** El camino completo: llega, se enruta, se llama al modelo y se escribe. */
function mensajeCompleto(parcial: Partial<Medicion['etapas']> = {}) {
  return medicion({
    recepcion: 1,
    enrutamiento: 30,
    cuota: 40,
    historial: 50,
    nlu: 1_200,
    persistencia: 80,
    bitacora: 20,
    ...parcial,
  });
}

describe('percentiles', () => {
  it('rango mas cercano, sin interpolar', () => {
    const muestras = Array.from({ length: 100 }, (_, i) => i + 1);

    expect(percentiles(muestras)).toEqual({
      muestras: 100,
      p50: 50,
      p95: 95,
      p99: 99,
      max: 100,
    });
  });

  // Interpolar inventaria un numero que ningun mensaje tuvo. El p95 tiene que
  // ser una latencia que alguien de verdad esperó.
  it('todo percentil es un valor que de verdad ocurrio', () => {
    const muestras = [10, 10, 10, 9_000];
    const resultado = percentiles(muestras);

    for (const valor of [resultado.p50, resultado.p95, resultado.p99]) {
      expect(muestras).toContain(valor);
    }
  });

  it('con una sola muestra, todos los percentiles son ella', () => {
    expect(percentiles([42])).toEqual({
      muestras: 1,
      p50: 42,
      p95: 42,
      p99: 42,
      max: 42,
    });
  });

  it('no se altera el arreglo que recibe', () => {
    const muestras = [3, 1, 2];
    percentiles(muestras);
    expect(muestras).toEqual([3, 1, 2]);
  });

  it('serie vacia no rompe', () => {
    expect(percentiles([])).toEqual({
      muestras: 0,
      p50: 0,
      p95: 0,
      p99: 0,
      max: 0,
    });
  });
});

describe('LatenciaService', () => {
  it('sin muestras el resumen es honesto, no ceros', () => {
    const resumen = new LatenciaService().resumen();

    expect(resumen.total).toBeNull();
    expect(resumen.desde).toBeNull();
    expect(resumen.etapas).toEqual([]);
    expect(resumen.mensajes).toBe(0);
    expect(resumen.clasificacion.atendido).toBe(0);
  });

  it('un mensaje atendido aporta una muestra a cada etapa que recorrio', () => {
    const latencia = new LatenciaService();

    latencia.registrar(mensajeCompleto(), 'atendido');
    const resumen = latencia.resumen();

    expect(resumen.mensajes).toBe(1);
    expect(resumen.mensajesCompletos).toBe(1);
    expect(resumen.total?.p50).toBe(1_421);
    expect(resumen.etapas.map((e) => e.etapa)).toEqual([
      'recepcion',
      'enrutamiento',
      'cuota',
      'historial',
      'nlu',
      'persistencia',
      'bitacora',
    ]);
  });

  it('las etapas se listan en el orden del recorrido, no al azar', () => {
    const latencia = new LatenciaService();

    latencia.registrar(mensajeCompleto(), 'atendido');

    const indices = resumenDe(latencia).etapas.map((e) => e.etapa);
    expect(indices.indexOf('enrutamiento')).toBeLessThan(
      indices.indexOf('nlu'),
    );
    expect(indices.indexOf('nlu')).toBeLessThan(indices.indexOf('bitacora'));
  });

  describe('lo que NO debe entrar en la ventana', () => {
    // Un duplicado devuelve una respuesta ya calculada; un limitado no hace
    // nada. Los dos contestan en microsegundos: contarlos bajaria los
    // percentiles sin que el sistema haya mejorado en nada.
    it('duplicados y limitados se cuentan pero no aportan muestras', () => {
      const latencia = new LatenciaService();

      latencia.registrar(mensajeCompleto(), 'atendido');
      latencia.registrar(medicion({ recepcion: 0 }), 'duplicado');
      latencia.registrar(medicion({ recepcion: 1 }), 'limitado');

      const resumen = latencia.resumen();

      expect(resumen.mensajes).toBe(1);
      expect(resumen.clasificacion).toMatchObject({
        atendido: 1,
        duplicado: 1,
        limitado: 1,
      });
      expect(resumen.total?.muestras).toBe(1);
      expect(etapa(resumen, 'recepcion').muestras).toBe(1);
    });

    it('una etapa que no se recorrio no recibe un cero', () => {
      const latencia = new LatenciaService();

      // Un numero desconocido: se enruta, no se llama al modelo.
      latencia.registrar(
        medicion({ recepcion: 1, enrutamiento: 35 }),
        'sin_negocio',
      );

      const resumen = latencia.resumen();
      expect(resumen.etapas.map((e) => e.etapa)).toEqual([
        'recepcion',
        'enrutamiento',
      ]);
      expect(resumen.mensajesCompletos).toBe(0);
    });

    // Mezclar un "no estas registrado" de 40 ms con mensajes que llaman al
    // modelo deja un p50 que no le ocurre a nadie.
    it('el total solo mide los mensajes que recorrieron todo', () => {
      const latencia = new LatenciaService();

      latencia.registrar(mensajeCompleto(), 'atendido');
      for (let i = 0; i < 20; i++) {
        latencia.registrar(
          medicion({ recepcion: 1, enrutamiento: 39 }),
          'sin_negocio',
        );
      }

      const resumen = latencia.resumen();

      expect(resumen.mensajes).toBe(21);
      expect(resumen.total?.muestras).toBe(1);
      expect(resumen.total?.p50).toBe(1_421);
    });

    it('una muestra imposible de un reloj desfasado se descarta', () => {
      const latencia = new LatenciaService();

      latencia.registrar(mensajeCompleto(), 'atendido', -5_000);
      latencia.registrar(mensajeCompleto(), 'atendido', Number.NaN);
      latencia.registrar(mensajeCompleto(), 'atendido', 120);

      expect(etapa(resumenDe(latencia), 'transporte')).toMatchObject({
        muestras: 1,
        p50: 120,
      });
    });
  });

  describe('grupos: el error de sumar percentiles', () => {
    // Los percentiles NO se suman. Si se sumara el p95 de cada etapa de base
    // de datos, saldria un numero que no le paso a ningun mensaje real; el
    // grupo tiene que sumarse por mensaje y percentilarse despues.
    it('cada grupo se suma por mensaje, no por etapa', () => {
      const latencia = new LatenciaService();

      // Mensaje lento en enrutamiento, rapido en cuota.
      latencia.registrar(
        mensajeCompleto({
          enrutamiento: 500,
          cuota: 10,
          historial: 10,
          persistencia: 10,
          bitacora: 10,
        }),
        'atendido',
      );
      // Y el inverso: rapido en enrutamiento, lento en cuota.
      latencia.registrar(
        mensajeCompleto({
          enrutamiento: 10,
          cuota: 500,
          historial: 10,
          persistencia: 10,
          bitacora: 10,
        }),
        'atendido',
      );

      const bd = resumenDe(latencia).grupos.bd;

      // Cada mensaje gasto 540 ms de base de datos: el maximo es 540, no 1.000.
      expect(bd).toMatchObject({ muestras: 2, p50: 540, max: 540 });
    });

    it('el grupo nlu es la llamada al modelo', () => {
      const latencia = new LatenciaService();

      latencia.registrar(mensajeCompleto({ nlu: 900 }), 'atendido');

      expect(resumenDe(latencia).grupos.nlu).toMatchObject({ p50: 900 });
    });

    it('los grupos solo miran mensajes completos', () => {
      const latencia = new LatenciaService();

      latencia.registrar(
        medicion({ recepcion: 1, enrutamiento: 35 }),
        'sin_negocio',
      );

      expect(resumenDe(latencia).grupos.bd).toBeUndefined();
    });
  });

  describe('etapa envio: dos peticiones distintas', () => {
    it('se mide entre la entrega y la confirmacion del workflow', () => {
      const latencia = new LatenciaService();

      latencia.respuestaEntregada('msg-1');
      expect(latencia.envioConfirmado('msg-1')).toBe(true);

      const envio = etapa(resumenDe(latencia), 'envio');
      expect(envio.muestras).toBe(1);
      expect(envio.p50).toBeGreaterThanOrEqual(0);
      expect(envio.externa).toBe(true);
    });

    // Pasa de verdad: el proceso se reinicia entre una peticion y la otra.
    // Mejor una muestra menos que una inventada.
    it('una confirmacion sin entrega previa no inventa una muestra', () => {
      const latencia = new LatenciaService();

      expect(latencia.envioConfirmado('fantasma')).toBe(false);
      expect(resumenDe(latencia).grupos.envio).toBeUndefined();
    });

    it('confirmar dos veces el mismo mensaje solo cuenta una', () => {
      const latencia = new LatenciaService();

      latencia.respuestaEntregada('msg-1');
      latencia.envioConfirmado('msg-1');
      expect(latencia.envioConfirmado('msg-1')).toBe(false);

      expect(etapa(resumenDe(latencia), 'envio').muestras).toBe(1);
    });

    it('sin id no se guarda nada que esperar', () => {
      const latencia = new LatenciaService();

      latencia.respuestaEntregada(null);

      expect(resumenDe(latencia).etapas).toEqual([]);
    });

    it('el envio queda fuera del total del backend', () => {
      const latencia = new LatenciaService();

      latencia.registrar(mensajeCompleto(), 'atendido');
      latencia.respuestaEntregada('msg-1');
      latencia.envioConfirmado('msg-1');

      // El total sigue siendo el del backend: 1.421 ms.
      expect(resumenDe(latencia).total?.p50).toBe(1_421);
    });
  });

  describe('memoria acotada', () => {
    it('la ventana no crece mas alla de su tope', () => {
      const latencia = new LatenciaService();
      const tope = latencia.resumen().ventana.maximoMuestras;

      for (let i = 0; i < tope + 500; i++) {
        latencia.registrar(mensajeCompleto({ nlu: i }), 'atendido');
      }

      const resumen = latencia.resumen();

      expect(resumen.mensajes).toBe(tope);
      expect(etapa(resumen, 'nlu').muestras).toBe(tope);
      // Se van las viejas: la muestra mas chica que queda es la 500.
      expect(etapa(resumen, 'nlu').max).toBe(tope + 499);
      expect(resumen.clasificacion.atendido).toBe(tope + 500);
      // No puede haber mas completos que mensajes en la ventana.
      expect(resumen.mensajesCompletos).toBe(tope);
    });

    it('las entregas sin confirmar no crecen sin tope', () => {
      const latencia = new LatenciaService();

      // El workflow nunca confirma: 20.000 entregas, el doble del tope.
      for (let i = 0; i < 20_000; i++) {
        latencia.respuestaEntregada(`msg-${i}`);
      }

      // La ultima sigue ahi (se barren las viejas, no las nuevas).
      expect(latencia.envioConfirmado('msg-19999')).toBe(true);
      // Y la primera ya no.
      expect(latencia.envioConfirmado('msg-0')).toBe(false);
    });
  });

  // Lo llama el camino critico de un mensaje de WhatsApp: si medir falla, el
  // tendero no se puede quedar sin respuesta.
  it('registrar nunca lanza, pase lo que pase', () => {
    const latencia = new LatenciaService();
    const roto = { totalMs: 1, etapas: null } as unknown as Medicion;

    expect(() => latencia.registrar(roto, 'atendido')).not.toThrow();
    expect(() => latencia.resumen()).not.toThrow();
  });

  it('la ventana dice que periodo cubre', () => {
    const latencia = new LatenciaService();

    latencia.registrar(mensajeCompleto(), 'atendido');
    const resumen = latencia.resumen();

    expect(Date.parse(resumen.desde!)).toBeLessThanOrEqual(
      Date.parse(resumen.hasta!),
    );
  });
});

// ---------------------------------------------------------------- ayudantes

function resumenDe(latencia: LatenciaService) {
  return latencia.resumen();
}

function etapa(
  resumen: ReturnType<LatenciaService['resumen']>,
  nombre: string,
) {
  const encontrada = resumen.etapas.find((e) => e.etapa === nombre);
  if (!encontrada) throw new Error(`No hay muestras de la etapa ${nombre}`);
  return encontrada;
}
