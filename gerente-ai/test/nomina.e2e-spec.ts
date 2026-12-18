import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { firmaDe } from '../src/auth/jwt-claims';
import { aplicarCabecerasDeSeguridad } from '../src/seguridad';
import { PrismaService } from '../src/services/prisma.service';
import { UserContextCacheService } from '../src/services/user-context-cache.service';
import { limpiar, sembrar, type Semilla } from './helpers/contexto';

/**
 * Pruebas E2E del módulo de nómina por HTTP contra Postgres real (SCRUM-57):
 * - Registro de pagos de nómina (completo, fecha explícita/automática, edición y borrado).
 * - Validaciones de contrato (ValidationPipe, campos obligatorios, rangos 0-100 y monto > 0).
 * - Consulta por trabajador, sede y rango de fechas.
 * - Verificación de cifrado/seguridad (JWT, revocación por passwordChangedAt, HSTS, no-referrer)
 *   y permisos multi-sede / límites de plan.
 */
describe('Módulo de nómina por HTTP (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let cache: UserContextCacheService;
  let s: Semilla;

  let dueno: string;
  let adminSedeA: string;
  let ajeno: string;
  let master: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    aplicarCabecerasDeSeguridad(app);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = moduleRef.get(PrismaService);
    jwt = moduleRef.get(JwtService);
    cache = moduleRef.get(UserContextCacheService);
  });

  afterAll(async () => {
    await limpiar(prisma);
    await app?.close();
  });

  beforeEach(async () => {
    cache.clear();
    await limpiar(prisma);
    s = await sembrar(prisma);
    dueno = sesion(s.duenoId);
    adminSedeA = sesion(s.adminSedeAId);
    ajeno = sesion(s.ajenoId);
    master = sesion(s.masterId, 'MASTER');
  });

  function sesion(
    usuarioId: string,
    rolGlobal: 'CLIENTE' | 'MASTER' = 'CLIENTE',
  ) {
    return jwt.sign(
      {
        sub: usuarioId,
        type: 'session',
        negocioId: null,
        role: null,
        rolGlobal,
      },
      firmaDe('session'),
    );
  }

  const pagoCompleto = (extra: Record<string, unknown> = {}) => ({
    nombreTrabajador: 'Carlos Pérez',
    porcentajePago: 40,
    montoExacto: 800000,
    sedeId: s.sedeAId,
    ...extra,
  });

  const crear = (token: string, cuerpo: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/nomina')
      .set('Authorization', `Bearer ${token}`)
      .send(cuerpo);

  describe('registro', () => {
    it('guarda el pago en Postgres y lo devuelve con sus valores decimales', async () => {
      const res = await crear(
        dueno,
        pagoCompleto({ nombreTrabajador: '  Carlos Pérez  ' }),
      );

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        nombreTrabajador: 'Carlos Pérez',
        sedeId: s.sedeAId,
      });

      const id = (res.body as { id: string }).id;
      const guardado = await prisma.pagoNomina.findUnique({ where: { id } });
      expect(guardado).not.toBeNull();
      expect(Number(guardado!.porcentajePago)).toBe(40);
      expect(Number(guardado!.montoExacto)).toBe(800000);
      expect(guardado!.fechaPago).toBeInstanceOf(Date);
    });

    it('permite actualizar y eliminar un pago propio', async () => {
      const creado = await crear(dueno, pagoCompleto());
      const id = (creado.body as { id: string }).id;

      const editado = await request(app.getHttpServer())
        .patch(`/nomina/${id}`)
        .set('Authorization', `Bearer ${dueno}`)
        .send({ porcentajePago: 60, montoExacto: 1200000 });

      expect(editado.status).toBe(200);
      expect(
        Number((editado.body as { montoExacto: string }).montoExacto),
      ).toBe(1200000);

      const borrado = await request(app.getHttpServer())
        .delete(`/nomina/${id}`)
        .set('Authorization', `Bearer ${dueno}`);

      expect(borrado.status).toBe(200);
      expect(await prisma.pagoNomina.findUnique({ where: { id } })).toBeNull();
    });
  });

  describe('validaciones', () => {
    it.each(['nombreTrabajador', 'porcentajePago', 'montoExacto', 'sedeId'])(
      'sin %s responde 400 y no guarda en Postgres',
      async (campo) => {
        const cuerpo = pagoCompleto();
        delete cuerpo[campo];

        const res = await crear(dueno, cuerpo);

        expect(res.status).toBe(400);
        expect(await prisma.pagoNomina.count()).toBe(0);
      },
    );

    it.each([
      ['nombreTrabajador en blanco', { nombreTrabajador: '   ' }],
      ['porcentajePago vacío', { porcentajePago: '' }],
      ['porcentajePago < 0', { porcentajePago: -1 }],
      ['porcentajePago > 100', { porcentajePago: 100.01 }],
      ['montoExacto en 0', { montoExacto: 0 }],
      ['montoExacto negativo', { montoExacto: -500 }],
      ['fechaPago inválida', { fechaPago: 'fecha-invalida' }],
      ['campo no permitido', { extraInventado: true }],
    ])('rechaza %s con 400', async (_caso, extra) => {
      const res = await crear(dueno, pagoCompleto(extra));

      expect(res.status).toBe(400);
      expect(await prisma.pagoNomina.count()).toBe(0);
    });
  });

  describe('consulta', () => {
    beforeEach(async () => {
      await crear(
        dueno,
        pagoCompleto({
          nombreTrabajador: 'Carlos Pérez',
          porcentajePago: 40,
          montoExacto: 800000,
          fechaPago: '2026-11-01T12:00:00.000Z',
          sedeId: s.sedeAId,
        }),
      );
      await crear(
        dueno,
        pagoCompleto({
          nombreTrabajador: 'María Gómez',
          porcentajePago: 50,
          montoExacto: 1200000,
          fechaPago: '2026-11-10T12:00:00.000Z',
          sedeId: s.sedeBId,
        }),
      );
    });

    it('consulta pagos por trabajador con GET /nomina/trabajador/:nombre', async () => {
      const res = await request(app.getHttpServer())
        .get('/nomina/trabajador/carlos')
        .set('Authorization', `Bearer ${dueno}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(
        (res.body as { nombreTrabajador: string }[])[0].nombreTrabajador,
      ).toBe('Carlos Pérez');
    });

    it('filtra por sede y rango de fechas inclusivo', async () => {
      const res = await request(app.getHttpServer())
        .get(
          `/nomina?sedeId=${s.sedeBId}&fechaInicio=2026-11-10&fechaFin=2026-11-10`,
        )
        .set('Authorization', `Bearer ${dueno}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(
        (res.body as { nombreTrabajador: string }[])[0].nombreTrabajador,
      ).toBe('María Gómez');
    });
  });

  describe('cifrado y permisos', () => {
    it('cierra todas las rutas sin token (401) y rechaza tokens de otra audiencia', async () => {
      const resSinToken = await request(app.getHttpServer()).get('/nomina');
      expect(resSinToken.status).toBe(401);

      const tokenReset = jwt.sign(
        { sub: s.duenoId, type: 'password-reset' },
        firmaDe('password-reset'),
      );
      const resReset = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${tokenReset}`);
      expect(resReset.status).toBe(401);
    });

    it('revoca la sesión en /nomina al cambiar passwordChangedAt', async () => {
      await prisma.usuario.update({
        where: { id: s.duenoId },
        data: { passwordChangedAt: new Date(Date.now() + 5000) },
      });
      cache.invalidateUser(s.duenoId);

      const res = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${dueno}`);
      expect(res.status).toBe(401);
    });

    it('emite cabeceras de cifrado en tránsito (HSTS) y no-referrer en /nomina', async () => {
      const res = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${dueno}`);

      expect(res.status).toBe(200);
      expect(res.headers['strict-transport-security']).toContain(
        'max-age=31536000',
      );
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });

    it('aísla por sede: admin de sede A no accede a sede B ni usuario ajeno accede a nada', async () => {
      const creadoB = await crear(dueno, pagoCompleto({ sedeId: s.sedeBId }));
      const idB = (creadoB.body as { id: string }).id;

      expect(
        (await crear(adminSedeA, pagoCompleto({ sedeId: s.sedeBId }))).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .get(`/nomina/${idB}`)
            .set('Authorization', `Bearer ${adminSedeA}`)
        ).status,
      ).toBe(403);
      expect(
        (await crear(ajeno, pagoCompleto({ sedeId: s.sedeAId }))).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .delete(`/nomina/${idB}`)
            .set('Authorization', `Bearer ${ajeno}`)
        ).status,
      ).toBe(403);

      const listaAjeno = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${ajeno}`);
      expect(listaAjeno.status).toBe(200);
      expect(listaAjeno.body).toEqual([]);

      const listaMaster = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${master}`);
      expect(listaMaster.status).toBe(200);
      expect((listaMaster.body as { id: string }[]).map((p) => p.id)).toContain(
        idB,
      );
    });

    it('impide registrar en sede restringida por vencimiento de plan pero conserva lectura', async () => {
      await prisma.negocio.update({
        where: { id: s.negocioId },
        data: { plan: 1, planVenceEl: new Date(Date.now() - 86_400_000) },
      });
      cache.clear();

      expect(
        (await crear(dueno, pagoCompleto({ sedeId: s.sedeBId }))).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .get(`/nomina?sedeId=${s.sedeBId}`)
            .set('Authorization', `Bearer ${dueno}`)
        ).status,
      ).toBe(200);
    });
  });
});
