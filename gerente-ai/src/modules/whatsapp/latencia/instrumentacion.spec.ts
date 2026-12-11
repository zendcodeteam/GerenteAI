import { ConfigService } from '@nestjs/config';

import { LlmError } from '../../../ai/core/llm.errors';
import type { PrismaService } from '../../../services/prisma.service';
import { WhatsAppMessageService } from '../../finance-ai/services/whatsapp-message.service';
import { LimitePorRemitenteService } from '../services/limite-por-remitente.service';
import { MessageDedupeService } from '../services/message-dedupe.service';
import { WhatsappInterpretService } from '../services/whatsapp-interpret.service';
import type { WhatsappRoutingService } from '../services/whatsapp-routing.service';
import { LatenciaService } from './latencia.service';

/**
 * El cableado: que la instrumentacion mida el flujo REAL y no una maqueta.
 *
 * Las pruebas de `cronometro.spec.ts` y `latencia.service.spec.ts` verifican
 * que las piezas calculan bien. Lo que se verifica aqui es lo otro, que es
 * donde fallan estas cosas: que cada camino de salida del servicio cierre su
 * medicion, que la llamada al modelo quede separada de la escritura, y que
 * medir no cambie en nada lo que recibe el usuario.
 */

const ESPERA_DEL_MODELO_MS = 40;
/** Lo que el proveedor reporta como latencia propia: menos que la espera. */
const LATENCIA_DEL_MODELO_MS = 25;

const esperar = (ms: number) => new Promise((listo) => setTimeout(listo, ms));

function respuestaDelCerebro(latencyMs = LATENCIA_DEL_MODELO_MS) {
  return {
    intent: {
      type: 'expense',
      amount: 8_000,
      category: 'mercancia',
      concept: 'mercancia',
      responseText: 'Listo, registre $8.000 de mercancia.',
      queryPeriod: null,
      confidence: 0.95,
      movements: [],
      declaredTotal: null,
    },
    transactions: [],
    transaction: null,
    summary: null,
    replyText: 'Listo, registre $8.000 de mercancia.',
    meta: {
      promptVersion: 'v1',
      provider: 'fake',
      model: 'fake-1',
      latencyMs,
      costUsd: 0,
    },
  };
}

function armar(
  opciones: {
    /** null = el remitente no tiene negocio asociado. */
    conNegocio?: boolean;
    /** La IA falla y se responde el texto degradado. */
    falla?: boolean;
    /** El fallo no es del modelo, sino de lo que viene despues. */
    fallaFueraDelModelo?: boolean;
    latencyMs?: number;
  } = {},
) {
  const {
    conNegocio = true,
    falla = false,
    fallaFueraDelModelo = false,
  } = opciones;

  const prisma = {
    mensaje: {
      findMany: () => Promise.resolve([]),
      create: ({ data }: { data: unknown }) =>
        Promise.resolve({ ...(data as object), id: 'mensaje-de-luka' }),
      findFirst: () => Promise.resolve(null),
      updateMany: () => Promise.resolve({ count: 1 }),
    },
  } as unknown as PrismaService;

  const routing = {
    resolve: () =>
      Promise.resolve(
        conNegocio
          ? {
              negocioId: 'n1',
              negocioNombre: 'Panadería El Virrey',
              sedeId: 'sede-1',
              sedeNombre: 'Sede principal',
              plan: 'asistente',
              planName: 'Asistente',
              planIsFree: true,
              currency: 'COP',
              diaInicioPeriodo: 1,
              contexto: null,
            }
          : null,
      ),
    findUsuarioSinNegocio: () => Promise.resolve(null),
  } as unknown as WhatsappRoutingService;

  const whatsapp = {
    handleMessage: async () => {
      // El bloque del cerebro tarda de verdad, para que haya algo que repartir
      // entre la llamada al modelo y lo que se escribe despues.
      await esperar(ESPERA_DEL_MODELO_MS);
      if (fallaFueraDelModelo)
        throw new Error('fallo al escribir el movimiento');
      if (falla) {
        throw new LlmError('server', 'gemini respondió 503', {
          providerId: 'gemini',
        });
      }
      return respuestaDelCerebro(opciones.latencyMs);
    },
  } as unknown as WhatsAppMessageService;

  const latencia = new LatenciaService();
  const service = new WhatsappInterpretService(
    routing,
    whatsapp,
    new MessageDedupeService(),
    prisma,
    { get: () => undefined } as unknown as ConfigService,
    undefined,
    new LimitePorRemitenteService(),
    latencia,
  );

  return { service, latencia };
}

const mensaje = (extra: Record<string, unknown> = {}) => ({
  message: 'compre mercancia por 8000',
  phone: '573001234567',
  messageId: `wamid.${Math.random()}`,
  ...extra,
});

describe('Instrumentación de latencia sobre el flujo real', () => {
  describe('un mensaje atendido', () => {
    it('devuelve el desglose de todas las etapas que recorrio', async () => {
      const { service } = armar();

      const respuesta = await service.interpret(mensaje());

      expect(Object.keys(respuesta.meta.etapas).sort()).toEqual([
        'bitacora',
        'cuota',
        'enrutamiento',
        'historial',
        'nlu',
        'persistencia',
        'recepcion',
      ]);
    });

    // El unico que sabe cuanto tardo el modelo es el proveedor. Si esto se
    // rompe, todo el tiempo de la IA se contaria como tiempo de escritura y el
    // tablero senalaria al culpable equivocado.
    it('separa la llamada al modelo de lo que se escribe despues', async () => {
      const { service, latencia } = armar();

      const respuesta = await service.interpret(mensaje());

      expect(respuesta.meta.etapas.nlu).toBe(LATENCIA_DEL_MODELO_MS);
      expect(respuesta.meta.etapas.persistencia).toBeGreaterThanOrEqual(0);
      expect(latencia.resumen().grupos.nlu?.p50).toBe(LATENCIA_DEL_MODELO_MS);
    });

    it('el desglose cuadra con el total medido', async () => {
      const { service, latencia } = armar();

      const respuesta = await service.interpret(mensaje());
      const suma = Object.values(respuesta.meta.etapas).reduce(
        (a, b) => a + b,
        0,
      );

      expect(latencia.resumen().total?.max).toBe(suma);
    });

    // `durationMs` es el contrato viejo y se mide con otro reloj: no tiene por
    // que coincidir al milisegundo, pero si tiene que hablar del mismo mensaje.
    it('no contradice el durationMs que ya devolvia', async () => {
      const { service } = armar();

      const respuesta = await service.interpret(mensaje());
      const suma = Object.values(respuesta.meta.etapas).reduce(
        (a, b) => a + b,
        0,
      );

      expect(Math.abs(respuesta.meta.durationMs - suma)).toBeLessThan(20);
    });

    it('queda registrado como mensaje completo', async () => {
      const { service, latencia } = armar();

      await service.interpret(mensaje());
      const resumen = latencia.resumen();

      expect(resumen).toMatchObject({
        mensajes: 1,
        mensajesCompletos: 1,
        clasificacion: { atendido: 1, degradado: 0 },
      });
      expect(resumen.grupos.bd?.muestras).toBe(1);
      expect(resumen.desde).not.toBeNull();
    });
  });

  describe('cada camino de salida se mide y se clasifica', () => {
    it('un remitente sin negocio no aporta muestra de modelo', async () => {
      const { service, latencia } = armar({ conNegocio: false });

      const respuesta = await service.interpret(mensaje());
      const resumen = latencia.resumen();

      expect(respuesta.interpreted.type).toBe('no_registrado');
      expect(respuesta.meta.etapas.nlu).toBeUndefined();
      expect(resumen.clasificacion.sin_negocio).toBe(1);
      expect(resumen.mensajesCompletos).toBe(0);
      expect(resumen.total).toBeNull();
    });

    it('una respuesta degradada se cuenta aparte de las atendidas', async () => {
      const { service, latencia } = armar({ falla: true });

      const respuesta = await service.interpret(mensaje());
      const resumen = latencia.resumen();

      expect(respuesta.ok).toBe(false);
      expect(resumen.clasificacion).toMatchObject({
        atendido: 0,
        degradado: 1,
      });
      // Llego hasta el cerebro: esas etapas si se midieron.
      expect(respuesta.meta.etapas.historial).toBeGreaterThanOrEqual(0);
    });

    // Lo encontro una prueba manual: Gemini devolvio 503 y los 8,4 s de sus
    // tres reintentos aparecian como tiempo de base de datos. Un tablero que
    // senala al culpable equivocado es peor que no tener tablero.
    it('si falla el modelo, el tiempo es de nlu y no de la base de datos', async () => {
      const { service } = armar({ falla: true });

      const respuesta = await service.interpret(mensaje());

      expect(respuesta.meta.etapas.nlu).toBeGreaterThanOrEqual(
        ESPERA_DEL_MODELO_MS,
      );
      expect(respuesta.meta.etapas.persistencia).toBeUndefined();
    });

    it('si falla lo de despues del modelo, el tiempo es de persistencia', async () => {
      const { service } = armar({ fallaFueraDelModelo: true });

      const respuesta = await service.interpret(mensaje());

      expect(respuesta.meta.etapas.persistencia).toBeGreaterThanOrEqual(
        ESPERA_DEL_MODELO_MS,
      );
      expect(respuesta.meta.etapas.nlu).toBeUndefined();
    });

    // Paso por el modelo, pero el usuario no recibio lo que pidio: mezclarlo
    // con los mensajes que funcionaron falsearia el p95 del tablero.
    it('un degradado no entra en el total aunque haya llamado al modelo', async () => {
      const { service, latencia } = armar({ falla: true });

      await service.interpret(mensaje());
      const resumen = latencia.resumen();

      expect(resumen.mensajesCompletos).toBe(0);
      expect(resumen.total).toBeNull();
      expect(resumen.grupos.bd).toBeUndefined();
      // Pero su etapa nlu si queda registrada, que es donde se ve el problema.
      expect(resumen.etapas.find((e) => e.etapa === 'nlu')?.muestras).toBe(1);
    });

    it('un duplicado se cuenta pero no ensucia los percentiles', async () => {
      const { service, latencia } = armar();
      const repetido = mensaje({ messageId: 'wamid.repetido' });

      await service.interpret(repetido);
      const segunda = await service.interpret(repetido);
      const resumen = latencia.resumen();

      expect(segunda.meta.duplicate).toBe(true);
      expect(resumen.clasificacion).toMatchObject({
        atendido: 1,
        duplicado: 1,
      });
      // Una sola muestra: la del mensaje que de verdad hizo el trabajo.
      expect(resumen.total?.muestras).toBe(1);
      expect(resumen.mensajes).toBe(1);
    });

    it('quien supera su limite se cuenta como limitado', async () => {
      const { service, latencia } = armar();
      const limite = new LimitePorRemitenteService().limite;

      for (let i = 0; i <= limite; i++) {
        await service.interpret(mensaje());
      }
      const resumen = latencia.resumen();

      expect(resumen.clasificacion.limitado).toBe(1);
      expect(resumen.clasificacion.atendido).toBe(limite);
      expect(resumen.mensajes).toBe(limite);
    });

    // Una foto en el plan gratuito no llega al modelo: el proveedor reporta 0.
    it('un camino que no llama al modelo no pasa por completo', async () => {
      const { service, latencia } = armar({ latencyMs: 0 });

      const respuesta = await service.interpret(mensaje());

      expect(respuesta.meta.etapas.nlu).toBeUndefined();
      expect(latencia.resumen().mensajesCompletos).toBe(0);
    });
  });

  describe('etapa envio: la cierra el workflow', () => {
    it('se mide cuando el workflow confirma el envio', async () => {
      const { service, latencia } = armar();

      const respuesta = await service.interpret(mensaje());
      await service.registrarEnvio(
        respuesta.meta.assistantMessageId!,
        'wamid.enviado',
      );

      const envio = latencia.resumen().grupos.envio;
      expect(envio?.muestras).toBe(1);
    });

    it('sin confirmacion no hay muestra de envio', async () => {
      const { service, latencia } = armar();

      await service.interpret(mensaje());

      expect(latencia.resumen().grupos.envio).toBeUndefined();
    });
  });

  describe('etapa transporte: la marca del workflow', () => {
    it('se mide cuando el workflow manda recibidoEn', async () => {
      const { service, latencia } = armar();

      await service.interpret(
        mensaje({ recibidoEn: new Date(Date.now() - 300).toISOString() }),
      );

      const transporte = latencia
        .resumen()
        .etapas.find((e) => e.etapa === 'transporte');

      expect(transporte?.muestras).toBe(1);
      expect(transporte?.p50).toBeGreaterThanOrEqual(300);
      expect(transporte?.externa).toBe(true);
    });

    // Es lo que pasa hoy: el workflow todavia no manda la marca.
    it('sin la marca, todo sigue igual y la etapa no aparece', async () => {
      const { service, latencia } = armar();

      const respuesta = await service.interpret(mensaje());

      expect(respuesta.ok).toBe(true);
      expect(
        latencia.resumen().etapas.some((e) => e.etapa === 'transporte'),
      ).toBe(false);
    });

    it('una marca disparatada se descarta en vez de envenenar el percentil', async () => {
      const { service, latencia } = armar();

      // Reloj del workflow adelantado (marca en el futuro) y marca vieja.
      await service.interpret(
        mensaje({ recibidoEn: new Date(Date.now() + 60_000).toISOString() }),
      );
      await service.interpret(
        mensaje({
          recibidoEn: new Date(Date.now() - 86_400_000).toISOString(),
        }),
      );

      expect(
        latencia.resumen().etapas.some((e) => e.etapa === 'transporte'),
      ).toBe(false);
    });
  });

  // La regla de oro del servicio: nunca deja al usuario sin respuesta. Una
  // metrica no puede ser la excepcion.
  it('si registrar la latencia falla, el mensaje se responde igual', async () => {
    const { service, latencia } = armar();
    jest.spyOn(latencia, 'registrar').mockImplementation(() => {
      throw new Error('el tablero se cayo');
    });

    const respuesta = await service.interpret(mensaje());

    expect(respuesta.ok).toBe(true);
    expect(respuesta.reply).toContain('registre');
  });
});
