import { ValidationPipe } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { firmaDe, JWT_ISSUER } from '../auth/jwt-claims';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { aplicarCabecerasDeSeguridad } from '../seguridad';
import { NegociosService } from '../services/negocios.service';
import { NominaService } from '../services/nomina.service';
import { PlanesService } from '../services/planes.service';
import { PrismaService } from '../services/prisma.service';
import { UserContextCacheService } from '../services/user-context-cache.service';
import { NominaController } from './nomina.controller';

interface PagoNominaRow {
  id: string;
  nombreTrabajador: string;
  porcentajePago: Prisma.Decimal;
  montoExacto: Prisma.Decimal;
  fechaPago: Date;
  createdAt: Date;
  updatedAt: Date;
  sedeId: string;
}

interface SedeRow {
  id: string;
  nombre: string;
  negocioId: string;
  createdAt: Date;
}

interface NegocioRow {
  id: string;
  nombre: string;
  plan: number;
  planVenceEl: Date | null;
}

interface UsuarioRow {
  id: string;
  passwordChangedAt: Date | null;
}

/**
 * Crea un doble de Prisma en memoria que respeta las consultas reales de
 * JwtStrategy, NegociosService y NominaService para probar la tubería HTTP
 * completa (guards, cifrado/headers, ValidationPipe y permisos multi-sede)
 * en cualquier máquina sin depender de Postgres externo.
 */
function crearPrismaEnMemoria() {
  const usuarios = new Map<string, UsuarioRow>();
  const negocios = new Map<string, NegocioRow>();
  const sedes = new Map<string, SedeRow>();
  const usuarioNegocios: { usuarioId: string; negocioId: string }[] = [];
  const usuarioSedes: { usuarioId: string; sedeId: string }[] = [];
  const pagos: PagoNominaRow[] = [];
  let seq = 1;

  const sembrar = (plan = 5, planVenceEl: Date | null = null) => {
    usuarios.clear();
    negocios.clear();
    sedes.clear();
    usuarioNegocios.length = 0;
    usuarioSedes.length = 0;
    pagos.length = 0;
    seq = 1;

    usuarios.set('dueno-1', { id: 'dueno-1', passwordChangedAt: null });
    usuarios.set('admin-a', { id: 'admin-a', passwordChangedAt: null });
    usuarios.set('ajeno-1', { id: 'ajeno-1', passwordChangedAt: null });
    usuarios.set('huerfano-1', { id: 'huerfano-1', passwordChangedAt: null });
    usuarios.set('master-1', { id: 'master-1', passwordChangedAt: null });

    negocios.set('neg-1', {
      id: 'neg-1',
      nombre: 'Tienda Central',
      plan,
      planVenceEl:
        planVenceEl === null && plan > 1
          ? new Date(Date.now() + 30 * 86_400_000)
          : planVenceEl,
    });
    negocios.set('neg-2', {
      id: 'neg-2',
      nombre: 'Competencia SAS',
      plan: 5,
      planVenceEl: new Date(Date.now() + 30 * 86_400_000),
    });

    sedes.set('sede-a', {
      id: 'sede-a',
      nombre: 'Sede Centro',
      negocioId: 'neg-1',
      createdAt: new Date('2026-01-01T10:00:00Z'),
    });
    sedes.set('sede-b', {
      id: 'sede-b',
      nombre: 'Sede Norte',
      negocioId: 'neg-1',
      createdAt: new Date('2026-01-02T10:00:00Z'),
    });
    sedes.set('sede-ajena', {
      id: 'sede-ajena',
      nombre: 'Sede Rival',
      negocioId: 'neg-2',
      createdAt: new Date('2026-01-03T10:00:00Z'),
    });

    usuarioNegocios.push({ usuarioId: 'dueno-1', negocioId: 'neg-1' });
    usuarioNegocios.push({ usuarioId: 'ajeno-1', negocioId: 'neg-2' });
    usuarioSedes.push({ usuarioId: 'admin-a', sedeId: 'sede-a' });
  };

  const prisma = {
    sembrar,
    usuarios,
    negocios,
    pagos,
    usuario: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(usuarios.get(where.id) ?? null),
    },
    negocio: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(negocios.get(where.id) ?? null),
    },
    sede: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(sedes.get(where.id) ?? null),
      findMany: ({
        where,
        take,
      }: {
        where?: {
          negocioId?: string;
          negocio?: { usuariosNegocio: { some: { usuarioId: string } } };
        };
        take?: number;
      }) => {
        let lista = [...sedes.values()];
        if (where?.negocioId) {
          lista = lista.filter((s) => s.negocioId === where.negocioId);
        }
        const uid = where?.negocio?.usuariosNegocio?.some?.usuarioId;
        if (uid) {
          const propios = new Set(
            usuarioNegocios
              .filter((r) => r.usuarioId === uid)
              .map((r) => r.negocioId),
          );
          lista = lista.filter((s) => propios.has(s.negocioId));
        }
        lista.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        if (typeof take === 'number') {
          lista = lista.slice(0, take);
        }
        return Promise.resolve(lista);
      },
    },
    usuarioNegocio: {
      findUnique: ({
        where,
      }: {
        where: {
          usuarioId_negocioId: { usuarioId: string; negocioId: string };
        };
      }) => {
        const { usuarioId, negocioId } = where.usuarioId_negocioId;
        return Promise.resolve(
          usuarioNegocios.find(
            (r) => r.usuarioId === usuarioId && r.negocioId === negocioId,
          ) ?? null,
        );
      },
    },
    usuarioSede: {
      findUnique: ({
        where,
      }: {
        where: { usuarioId_sedeId: { usuarioId: string; sedeId: string } };
      }) => {
        const { usuarioId, sedeId } = where.usuarioId_sedeId;
        return Promise.resolve(
          usuarioSedes.find(
            (r) => r.usuarioId === usuarioId && r.sedeId === sedeId,
          ) ?? null,
        );
      },
      findMany: ({ where }: { where: { usuarioId: string } }) =>
        Promise.resolve(
          usuarioSedes
            .filter((r) => r.usuarioId === where.usuarioId)
            .map((r) => ({ sedeId: r.sedeId })),
        ),
    },
    pagoNomina: {
      create: ({ data }: { data: Prisma.PagoNominaUncheckedCreateInput }) => {
        const now = new Date();
        const row: PagoNominaRow = {
          id: `nomina-${seq++}`,
          nombreTrabajador: data.nombreTrabajador,
          porcentajePago: new Prisma.Decimal(
            data.porcentajePago as Prisma.Decimal.Value,
          ),
          montoExacto: new Prisma.Decimal(
            data.montoExacto as Prisma.Decimal.Value,
          ),
          fechaPago:
            data.fechaPago instanceof Date
              ? data.fechaPago
              : data.fechaPago
                ? new Date(data.fechaPago)
                : now,
          createdAt: now,
          updatedAt: now,
          sedeId: data.sedeId,
        };
        pagos.push(row);
        return Promise.resolve(row);
      },
      findMany: ({
        where,
      }: {
        where?: {
          sedeId?: string | { in: string[] };
          nombreTrabajador?: { contains: string; mode?: string };
          fechaPago?: { gte?: Date; lte?: Date };
        };
      }) => {
        let res = [...pagos];
        if (typeof where?.sedeId === 'string') {
          res = res.filter((p) => p.sedeId === where.sedeId);
        } else if (where?.sedeId && 'in' in where.sedeId) {
          const permitidas = new Set(where.sedeId.in);
          res = res.filter((p) => permitidas.has(p.sedeId));
        }
        if (where?.nombreTrabajador?.contains) {
          const needle = where.nombreTrabajador.contains.toLowerCase();
          res = res.filter((p) =>
            p.nombreTrabajador.toLowerCase().includes(needle),
          );
        }
        if (where?.fechaPago?.gte) {
          const gte = where.fechaPago.gte.getTime();
          res = res.filter((p) => p.fechaPago.getTime() >= gte);
        }
        if (where?.fechaPago?.lte) {
          const lte = where.fechaPago.lte.getTime();
          res = res.filter((p) => p.fechaPago.getTime() <= lte);
        }
        res.sort((a, b) => b.fechaPago.getTime() - a.fechaPago.getTime());
        return Promise.resolve(res);
      },
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(pagos.find((p) => p.id === where.id) ?? null),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Prisma.PagoNominaUpdateInput;
      }) => {
        const idx = pagos.findIndex((p) => p.id === where.id);
        const current = pagos[idx];
        const updated: PagoNominaRow = {
          ...current,
          nombreTrabajador:
            typeof data.nombreTrabajador === 'string'
              ? data.nombreTrabajador
              : current.nombreTrabajador,
          porcentajePago:
            data.porcentajePago instanceof Prisma.Decimal
              ? data.porcentajePago
              : current.porcentajePago,
          montoExacto:
            data.montoExacto instanceof Prisma.Decimal
              ? data.montoExacto
              : current.montoExacto,
          fechaPago:
            data.fechaPago instanceof Date ? data.fechaPago : current.fechaPago,
          updatedAt: new Date(),
        };
        pagos[idx] = updated;
        return Promise.resolve(updated);
      },
      delete: ({ where }: { where: { id: string } }) => {
        const idx = pagos.findIndex((p) => p.id === where.id);
        const [removed] = pagos.splice(idx, 1);
        return Promise.resolve(removed);
      },
    },
  };

  return prisma;
}

describe('NominaController (HTTP, validaciones, consulta, cifrado y permisos)', () => {
  const JWT_SECRET_PRUEBA = 'clave-secreta-pruebas-nomina-32chars!';
  let app: NestExpressApplication;
  let jwt: JwtService;
  let cache: UserContextCacheService;
  let prisma: ReturnType<typeof crearPrismaEnMemoria>;

  beforeAll(async () => {
    process.env.JWT_SECRET = JWT_SECRET_PRUEBA;
    prisma = crearPrismaEnMemoria();

    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({
          secret: JWT_SECRET_PRUEBA,
          signOptions: { expiresIn: '1h' },
        }),
      ],
      controllers: [NominaController],
      providers: [
        NominaService,
        NegociosService,
        PlanesService,
        UserContextCacheService,
        JwtStrategy,
        JwtAuthGuard,
        { provide: PrismaService, useValue: prisma },
      ],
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

    jwt = moduleRef.get(JwtService);
    cache = moduleRef.get(UserContextCacheService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    prisma.sembrar(5);
    cache.clear();
  });

  const tokenDe = (
    usuarioId: string,
    rolGlobal: 'CLIENTE' | 'MASTER' = 'CLIENTE',
  ) =>
    jwt.sign(
      {
        sub: usuarioId,
        type: 'session',
        negocioId: null,
        role: null,
        rolGlobal,
      },
      firmaDe('session'),
    );

  const pagoValido = (extra: Record<string, unknown> = {}) => ({
    nombreTrabajador: 'Carlos Pérez',
    porcentajePago: 40,
    montoExacto: 800000,
    sedeId: 'sede-a',
    ...extra,
  });

  const crear = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/nomina')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  describe('Registro de nómina por HTTP', () => {
    it('registra un pago completo, asigna fechaPago automática y devuelve 201', async () => {
      const token = tokenDe('dueno-1');
      const res = await crear(
        token,
        pagoValido({ nombreTrabajador: '  Carlos Pérez  ' }),
      );

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        nombreTrabajador: 'Carlos Pérez',
        sedeId: 'sede-a',
      });
      const body = res.body as {
        id: string;
        porcentajePago: string;
        montoExacto: string;
        fechaPago: string;
      };
      expect(Number(body.porcentajePago)).toBe(40);
      expect(Number(body.montoExacto)).toBe(800000);
      expect(new Date(body.fechaPago).toString()).not.toBe('Invalid Date');
      expect(prisma.pagos).toHaveLength(1);
    });

    it('respeta la fechaPago explícita enviada en formato ISO', async () => {
      const token = tokenDe('dueno-1');
      const res = await crear(
        token,
        pagoValido({ fechaPago: '2026-10-30T12:00:00.000Z' }),
      );

      expect(res.status).toBe(201);
      expect((res.body as { fechaPago: string }).fechaPago).toBe(
        '2026-10-30T12:00:00.000Z',
      );
    });

    it('permite actualizar parcialmente y eliminar un pago existente', async () => {
      const token = tokenDe('dueno-1');
      const creado = await crear(token, pagoValido());
      const id = (creado.body as { id: string }).id;

      const editado = await request(app.getHttpServer())
        .patch(`/nomina/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ porcentajePago: 55, montoExacto: 1100000 });

      expect(editado.status).toBe(200);
      expect(
        Number((editado.body as { montoExacto: string }).montoExacto),
      ).toBe(1100000);

      const eliminado = await request(app.getHttpServer())
        .delete(`/nomina/${id}`)
        .set('Authorization', `Bearer ${token}`);

      expect(eliminado.status).toBe(200);
      expect(prisma.pagos).toHaveLength(0);
    });
  });

  describe('Validaciones de entrada en tubería HTTP', () => {
    it.each(['nombreTrabajador', 'porcentajePago', 'montoExacto', 'sedeId'])(
      'sin %s responde 400 y no guarda nada',
      async (campo) => {
        const cuerpo = pagoValido();
        delete cuerpo[campo];

        const res = await crear(tokenDe('dueno-1'), cuerpo);

        expect(res.status).toBe(400);
        expect(prisma.pagos).toHaveLength(0);
      },
    );

    it.each([
      ['nombreTrabajador solo espacios', { nombreTrabajador: '   ' }],
      ['sedeId solo espacios', { sedeId: '   ' }],
      ['porcentajePago como cadena vacía', { porcentajePago: '' }],
      ['porcentajePago booleano false', { porcentajePago: false }],
      ['montoExacto booleano true', { montoExacto: true }],
      ['porcentajePago menor a 0', { porcentajePago: -1 }],
      ['porcentajePago mayor a 100', { porcentajePago: 100.01 }],
      ['porcentajePago con 3 decimales', { porcentajePago: 33.333 }],
      ['montoExacto igual a 0', { montoExacto: 0 }],
      ['montoExacto negativo', { montoExacto: -5000 }],
      ['montoExacto con 3 decimales', { montoExacto: 50000.123 }],
      ['fechaPago inválida', { fechaPago: 'ayer' }],
      ['campo no permitido en contrato', { bonoExtra: 100000 }],
    ])('rechaza %s con 400 y no persiste', async (_label, extra) => {
      const res = await crear(tokenDe('dueno-1'), pagoValido(extra));

      expect(res.status).toBe(400);
      expect(prisma.pagos).toHaveLength(0);
    });

    it('rechaza intentar cambiar sedeId al actualizar (forbidNonWhitelisted)', async () => {
      const token = tokenDe('dueno-1');
      const creado = await crear(token, pagoValido());
      const id = (creado.body as { id: string }).id;

      const res = await request(app.getHttpServer())
        .patch(`/nomina/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ sedeId: 'sede-b' });

      expect(res.status).toBe(400);
    });
  });

  describe('Consulta de pagos registrados por trabajador', () => {
    beforeEach(async () => {
      const dueno = tokenDe('dueno-1');
      await crear(
        dueno,
        pagoValido({
          nombreTrabajador: 'Carlos Pérez',
          porcentajePago: 40,
          montoExacto: 800000,
          fechaPago: '2026-11-01T12:00:00.000Z',
          sedeId: 'sede-a',
        }),
      );
      await crear(
        dueno,
        pagoValido({
          nombreTrabajador: 'María Gómez',
          porcentajePago: 50,
          montoExacto: 1200000,
          fechaPago: '2026-11-10T12:00:00.000Z',
          sedeId: 'sede-a',
        }),
      );
      await crear(
        dueno,
        pagoValido({
          nombreTrabajador: 'Carlos Pérez',
          porcentajePago: 35,
          montoExacto: 700000,
          fechaPago: '2026-11-15T12:00:00.000Z',
          sedeId: 'sede-b',
        }),
      );
    });

    it('lista pagos por trabajador con GET /nomina/trabajador/:nombre sin distinguir mayúsculas', async () => {
      const res = await request(app.getHttpServer())
        .get('/nomina/trabajador/carlos')
        .set('Authorization', `Bearer ${tokenDe('dueno-1')}`);

      expect(res.status).toBe(200);
      const lista = res.body as {
        nombreTrabajador: string;
        montoExacto: string;
      }[];
      expect(lista).toHaveLength(2);
      expect(Number(lista[0].montoExacto)).toBe(700000); // más reciente primero
      expect(Number(lista[1].montoExacto)).toBe(800000);
    });

    it('filtra por query params trabajador, sedeId y rango de fechas inclusivo', async () => {
      const res = await request(app.getHttpServer())
        .get(
          '/nomina?trabajador=maría&sedeId=sede-a&fechaInicio=2026-11-10&fechaFin=2026-11-10',
        )
        .set('Authorization', `Bearer ${tokenDe('dueno-1')}`);

      expect(res.status).toBe(200);
      const lista = res.body as { nombreTrabajador: string }[];
      expect(lista).toHaveLength(1);
      expect(lista[0].nombreTrabajador).toBe('María Gómez');
    });

    it('devuelve 400 cuando fechaInicio > fechaFin o fecha inválida en consulta', async () => {
      const resInvalida = await request(app.getHttpServer())
        .get('/nomina?fechaInicio=no-fecha')
        .set('Authorization', `Bearer ${tokenDe('dueno-1')}`);
      expect(resInvalida.status).toBe(400);

      const resInvertida = await request(app.getHttpServer())
        .get('/nomina?fechaInicio=2026-11-20&fechaFin=2026-11-01')
        .set('Authorization', `Bearer ${tokenDe('dueno-1')}`);
      expect(resInvertida.status).toBe(400);
    });

    it('devuelve 404 cuando el pago consultado por ID no existe', async () => {
      const res = await request(app.getHttpServer())
        .get('/nomina/pago-inexistente')
        .set('Authorization', `Bearer ${tokenDe('dueno-1')}`);

      expect(res.status).toBe(404);
    });
  });

  describe('Verificación de cifrado y seguridad de transporte/sesión', () => {
    it('rechaza con 401 cualquier endpoint de nómina sin token de sesión', async () => {
      const server = app.getHttpServer();
      expect(
        (await request(server).post('/nomina').send(pagoValido())).status,
      ).toBe(401);
      expect((await request(server).get('/nomina')).status).toBe(401);
      expect(
        (await request(server).get('/nomina/trabajador/Carlos')).status,
      ).toBe(401);
      expect((await request(server).get('/nomina/nomina-1')).status).toBe(401);
      expect(
        (
          await request(server)
            .patch('/nomina/nomina-1')
            .send({ montoExacto: 100 })
        ).status,
      ).toBe(401);
      expect((await request(server).delete('/nomina/nomina-1')).status).toBe(
        401,
      );
    });

    it('rechaza tokens manipulados o firmados con otro secreto', async () => {
      const tokenFalso = jwt.sign(
        { sub: 'dueno-1', type: 'session', rolGlobal: 'CLIENTE' },
        {
          secret: 'otro-secreto-distinto',
          issuer: JWT_ISSUER,
          audience: 'session',
        },
      );

      const res = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${tokenFalso}`);

      expect(res.status).toBe(401);
    });

    it('rechaza tokens con audiencia distinta (ej. password-reset o email-change)', async () => {
      const tokenReset = jwt.sign(
        { sub: 'dueno-1', type: 'password-reset' },
        firmaDe('password-reset'),
      );

      const res = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${tokenReset}`);

      expect(res.status).toBe(401);
    });

    it('revoca el acceso a nómina cuando el usuario cambia su contraseña (passwordChangedAt)', async () => {
      const token = tokenDe('dueno-1');
      // Primera consulta válida (puebla caché)
      const ok = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${token}`);
      expect(ok.status).toBe(200);

      // Simular cambio de contraseña posterior al iat del token e invalidación de caché
      prisma.usuarios.set('dueno-1', {
        id: 'dueno-1',
        passwordChangedAt: new Date(Date.now() + 5000),
      });
      cache.invalidateUser('dueno-1');

      const revocado = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${token}`);
      expect(revocado.status).toBe(401);
    });

    it('aplica cabeceras de cifrado en tránsito (HSTS) y privacidad (no-referrer) en /nomina', async () => {
      const res = await request(app.getHttpServer())
        .get('/nomina/trabajador/Carlos')
        .set('Authorization', `Bearer ${tokenDe('dueno-1')}`);

      expect(res.status).toBe(200);
      expect(res.headers['strict-transport-security']).toContain(
        'max-age=31536000',
      );
      expect(res.headers['strict-transport-security']).toContain(
        'includeSubDomains',
      );
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
    });

    it('preserva sslmode=require para cifrado de base de datos en PrismaService.buildPoolUrl', () => {
      const { url } = PrismaService.buildPoolUrl(
        'postgresql://user:pass@ep-odd-violet-pooler.c-4.us-east-2.aws.neon.tech/neondb?sslmode=require',
      );

      expect(url).toContain('sslmode=require');
      expect(url).toContain('pgbouncer=true');
    });

    it('no expone credenciales ni campos sensibles de usuario en la respuesta de nómina', async () => {
      const res = await crear(tokenDe('dueno-1'), pagoValido());

      expect(res.status).toBe(201);
      expect(res.body).not.toHaveProperty('password');
      expect(res.body).not.toHaveProperty('mfaSecret');
      expect(res.body).not.toHaveProperty('usuario');
    });
  });

  describe('Verificación de permisos multi-sede, aislamiento y planes', () => {
    let pagoSedeAId: string;
    let pagoSedeBId: string;
    let pagoAjenoId: string;

    beforeEach(async () => {
      const rA = await crear(
        tokenDe('dueno-1'),
        pagoValido({ nombreTrabajador: 'Trabajador A', sedeId: 'sede-a' }),
      );
      pagoSedeAId = (rA.body as { id: string }).id;

      const rB = await crear(
        tokenDe('dueno-1'),
        pagoValido({ nombreTrabajador: 'Trabajador B', sedeId: 'sede-b' }),
      );
      pagoSedeBId = (rB.body as { id: string }).id;

      const rAjeno = await crear(
        tokenDe('ajeno-1'),
        pagoValido({
          nombreTrabajador: 'Trabajador Rival',
          sedeId: 'sede-ajena',
        }),
      );
      pagoAjenoId = (rAjeno.body as { id: string }).id;
    });

    it('un admin de Sede A opera en su sede pero recibe 403 en Sede B y en sedes de otro negocio', async () => {
      const adminA = tokenDe('admin-a');

      // Permitido en Sede A
      expect(
        (await crear(adminA, pagoValido({ sedeId: 'sede-a' }))).status,
      ).toBe(201);

      // Denegado en Sede B (mismo negocio pero otra sede)
      expect(
        (await crear(adminA, pagoValido({ sedeId: 'sede-b' }))).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .get('/nomina?sedeId=sede-b')
            .set('Authorization', `Bearer ${adminA}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .get(`/nomina/${pagoSedeBId}`)
            .set('Authorization', `Bearer ${adminA}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .patch(`/nomina/${pagoSedeBId}`)
            .set('Authorization', `Bearer ${adminA}`)
            .send({ montoExacto: 999 })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .delete(`/nomina/${pagoSedeBId}`)
            .set('Authorization', `Bearer ${adminA}`)
        ).status,
      ).toBe(403);

      // Listado sin filtros solo retorna pagos de Sede A
      const listado = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${adminA}`);
      expect(listado.status).toBe(200);
      const sedesDevueltas = new Set(
        (listado.body as { sedeId: string }[]).map((p) => p.sedeId),
      );
      expect(sedesDevueltas).toEqual(new Set(['sede-a']));
    });

    it('un usuario ajeno no puede acceder ni modificar pagos de otro negocio y un huérfano ve lista vacía', async () => {
      const ajeno = tokenDe('ajeno-1');
      expect(
        (await crear(ajeno, pagoValido({ sedeId: 'sede-a' }))).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .get(`/nomina/${pagoSedeAId}`)
            .set('Authorization', `Bearer ${ajeno}`)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app.getHttpServer())
            .delete(`/nomina/${pagoSedeAId}`)
            .set('Authorization', `Bearer ${ajeno}`)
        ).status,
      ).toBe(403);

      const huerfano = tokenDe('huerfano-1');
      const resHuerfano = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${huerfano}`);
      expect(resHuerfano.status).toBe(200);
      expect(resHuerfano.body).toEqual([]);
    });

    it('el rol MASTER tiene acceso de lectura y consulta global', async () => {
      const master = tokenDe('master-1', 'MASTER');
      const res = await request(app.getHttpServer())
        .get('/nomina')
        .set('Authorization', `Bearer ${master}`);

      expect(res.status).toBe(200);
      const ids = (res.body as { id: string }[]).map((p) => p.id);
      expect(ids).toEqual(
        expect.arrayContaining([pagoSedeAId, pagoSedeBId, pagoAjenoId]),
      );
    });

    it('bloquea escritura en sede adicional cuando el plan limita maxSedes a 1, pero permite lectura', async () => {
      // Plan 1 (Asistente): solo habilita la primera sede (sede-a) para escritura
      prisma.sembrar(1, null);
      cache.clear();

      const dueno = tokenDe('dueno-1');
      const rA = await crear(dueno, pagoValido({ sedeId: 'sede-a' }));
      expect(rA.status).toBe(201);

      // Sede B queda en solo lectura
      const rB = await crear(dueno, pagoValido({ sedeId: 'sede-b' }));
      expect(rB.status).toBe(403);

      // Pero consultar Sede B sigue respondiendo 200
      const consultaB = await request(app.getHttpServer())
        .get('/nomina?sedeId=sede-b')
        .set('Authorization', `Bearer ${dueno}`);
      expect(consultaB.status).toBe(200);
    });
  });
});
