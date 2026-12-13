import type { RolGlobal } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { firmaDe } from '../src/auth/jwt-claims';
import type { ResumenLatencia } from '../src/modules/whatsapp/latencia/latencia.service';
import { PrismaService } from '../src/services/prisma.service';
import { limpiar } from './helpers/contexto';

/**
 * Quien puede ver la linea base, y que ve.
 *
 * Lo que esta prueba verifica y las unitarias no pueden: que la ruta este
 * cerrada a quien no es de la plataforma, que no haya quedado una segunda
 * puerta abierta, y —lo mas importante— que el tablero y el flujo de mensajes
 * compartan la MISMA instancia del servicio. Si Nest entregara dos, el tablero
 * mostraria siempre cero por mucho que el canal atendiera mensajes, y nadie se
 * enteraria hasta mirar en produccion.
 */
describe('Metricas de latencia (e2e)', () => {
  const CLAVE_N8N = 'clave-n8n-de-prueba';
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let tokenMaster: string;
  let tokenCliente: string;

  beforeAll(async () => {
    process.env.N8N_API_KEY = CLAVE_N8N;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 1);
    await app.init();

    prisma = moduleRef.get(PrismaService);
    jwt = moduleRef.get(JwtService);
    await limpiar(prisma);

    // Se firman los tokens a mano en vez de iniciar sesion porque un MASTER
    // no recibe sesion en el login: le toca pasar antes por el MFA.
    tokenMaster = await sesionDe('MASTER', 'master@test.local');
    tokenCliente = await sesionDe('CLIENTE', 'tendera@test.local');
  });

  afterAll(async () => {
    await app?.close();
  });

  async function sesionDe(rolGlobal: RolGlobal, email: string) {
    const usuario = await prisma.usuario.create({
      data: { nombre: rolGlobal, email, password: 'hash', rolGlobal },
    });

    return jwt.sign(
      {
        sub: usuario.id,
        type: 'session',
        negocioId: null,
        role: null,
        rolGlobal,
      },
      firmaDe('session'),
    );
  }

  const tablero = (token: string) =>
    request(app.getHttpServer())
      .get('/ai/metricas/latencia')
      .set('Authorization', `Bearer ${token}`);

  describe('quien puede verla', () => {
    it('sin sesion, no', async () => {
      const res = await request(app.getHttpServer()).get(
        '/ai/metricas/latencia',
      );

      expect(res.status).toBe(401);
    });

    // Es informacion de operacion de todo el producto, no de un negocio.
    it('una sesion normal tampoco', async () => {
      const res = await tablero(tokenCliente);

      expect(res.status).toBe(403);
    });

    it('un MASTER si', async () => {
      const res = await tablero(tokenMaster);

      expect(res.status).toBe(200);
    });

    // Regresion: estas metricas colgaron un tiempo del controlador del canal,
    // protegidas con la API key del workflow. Si esa puerta siguiera abierta,
    // bastaria tener la clave de n8n para leerlas.
    it('la API key del workflow ya no abre esta ruta', async () => {
      const res = await request(app.getHttpServer())
        .get('/ai/metricas/latencia')
        .set('x-api-key', CLAVE_N8N);

      expect(res.status).toBe(401);
    });

    // Regresion: hubo una pagina HTML publica para mirar esto desde el
    // navegador. Se quito al proteger la ruta con sesion.
    it('no queda ninguna pagina publica del tablero', async () => {
      const res = await request(app.getHttpServer()).get(
        '/ai/metricas/tablero',
      );

      expect(res.status).toBe(404);
    });
  });

  it('entrega el resumen con la forma que espera el panel', async () => {
    const resumen = (await tablero(tokenMaster)).body as ResumenLatencia;

    expect(typeof resumen.ventana.maximoMuestras).toBe('number');
    expect(typeof resumen.mensajes).toBe('number');
    expect(typeof resumen.mensajesCompletos).toBe('number');
    expect(Object.keys(resumen.clasificacion).sort()).toEqual([
      'atendido',
      'degradado',
      'duplicado',
      'error',
      'limitado',
      'sin_negocio',
    ]);
    expect(Array.isArray(resumen.etapas)).toBe(true);
  });

  // Un numero que no esta en ninguna sede: recorre recepcion y enrutamiento,
  // no llama al modelo y no gasta cuota de nadie. Suficiente para comprobar
  // que lo que mide el flujo es lo que lee el tablero.
  it('lo que mide el flujo es lo que muestra el tablero', async () => {
    const antes = (await tablero(tokenMaster)).body as ResumenLatencia;

    const mensaje = await request(app.getHttpServer())
      .post('/ai/interpret')
      .set('x-api-key', CLAVE_N8N)
      .send({
        message: 'hola',
        phone: '573009999999',
        messageId: `wamid.tablero.${Date.now()}`,
      });

    expect(mensaje.status).toBe(200);
    // El desglose viaja en la respuesta, junto al durationMs de siempre.
    const meta = (mensaje.body as { meta: { etapas: Record<string, number> } })
      .meta;
    expect(Object.keys(meta.etapas)).toEqual(['recepcion', 'enrutamiento']);

    const despues = (await tablero(tokenMaster)).body as ResumenLatencia;

    expect(despues.clasificacion.sin_negocio).toBe(
      antes.clasificacion.sin_negocio + 1,
    );
    expect(despues.mensajes).toBe(antes.mensajes + 1);
    expect(despues.etapas.map((e) => e.etapa)).toEqual(
      expect.arrayContaining(['recepcion', 'enrutamiento']),
    );
    expect(despues.desde).not.toBeNull();
  });

  // Mirar el tablero no puede exponer datos de ningun negocio.
  it('no devuelve ni telefonos ni nombres ni textos', async () => {
    await request(app.getHttpServer())
      .post('/ai/interpret')
      .set('x-api-key', CLAVE_N8N)
      .send({
        message: 'le fie 50000 a la senora Mercedes',
        phone: '573001112233',
        name: 'Mercedes',
        messageId: `wamid.privacidad.${Date.now()}`,
      });

    const crudo = JSON.stringify((await tablero(tokenMaster)).body);

    expect(crudo).not.toContain('573001112233');
    expect(crudo).not.toContain('Mercedes');
    expect(crudo).not.toContain('50000');
  });
});
