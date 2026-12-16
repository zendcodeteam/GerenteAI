import { Prisma } from '@prisma/client';

import {
  MAX_INTENTOS,
  RecordatoriosProgramadosService,
} from './recordatorios-programados.service';
import { PrismaService } from './prisma.service';

/**
 * SCRUM-38: el motor de recordatorios.
 *
 * Lo que se prueba aqui son las tres garantias que los avisos de fiados y los
 * de cuentas por pagar estaban resolviendo cada uno por su cuenta, y mal: que
 * el aviso salga a la hora de Bogota, que no salga dos veces, y que un envio
 * fallido se reintente en vez de desaparecer.
 */

type MockFn = jest.Mock;

interface MockPrisma {
  recordatorioProgramado: {
    create: MockFn;
    findMany: MockFn;
    findUniqueOrThrow: MockFn;
    update: MockFn;
    updateMany: MockFn;
  };
}

/** El error que lanza Prisma cuando choca con un indice unico. */
function errorDeUnico() {
  return new Prisma.PrismaClientKnownRequestError('ya existe', {
    code: 'P2002',
    clientVersion: '6.1.0',
  });
}

const BASE = {
  tipo: 'FIADO' as const,
  referenciaId: 'venta-1',
  sedeId: 'sede-1',
  destinatario: '573001234567',
  mensaje: 'Rosa te debe $50.000',
};

function fila(parcial: Record<string, unknown> = {}) {
  return {
    id: 'rec-1',
    ...BASE,
    programadoPara: new Date('2026-12-20T13:00:00.000Z'),
    estado: 'PENDIENTE',
    intentos: 0,
    ultimoError: null,
    enviadoEl: null,
    wamid: null,
    createdAt: new Date('2026-12-16T10:00:00.000Z'),
    updatedAt: new Date('2026-12-16T10:00:00.000Z'),
    ...parcial,
  };
}

describe('RecordatoriosProgramadosService', () => {
  let service: RecordatoriosProgramadosService;
  let prisma: MockPrisma;

  beforeEach(() => {
    prisma = {
      recordatorioProgramado: {
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: object }) =>
            Promise.resolve(fila(data as Record<string, unknown>)),
          ),
        findMany: jest.fn().mockResolvedValue([]),
        findUniqueOrThrow: jest.fn(),
        update: jest
          .fn()
          .mockImplementation(({ data }: { data: object }) =>
            Promise.resolve(fila(data as Record<string, unknown>)),
          ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    service = new RecordatoriosProgramadosService(
      prisma as unknown as PrismaService,
    );
  });

  describe('la hora de salida se calcula en Bogota', () => {
    it('un aviso de las 8 sale a las 8 de Colombia, no del contenedor', async () => {
      await service.programar({ ...BASE, fecha: '2026-12-20', hora: 8 });

      const [{ data }] = prisma.recordatorioProgramado.create.mock.calls[0] as [
        { data: { programadoPara: Date } },
      ];
      // 8:00 en Bogota (UTC-5) son las 13:00 UTC.
      expect(data.programadoPara.toISOString()).toBe(
        '2026-12-20T13:00:00.000Z',
      );
    });

    it('sin hora, a las 8 de la mañana', async () => {
      await service.programar({ ...BASE, fecha: '2026-12-20' });

      const [{ data }] = prisma.recordatorioProgramado.create.mock.calls[0] as [
        { data: { programadoPara: Date } },
      ];
      expect(data.programadoPara.toISOString()).toBe(
        '2026-12-20T13:00:00.000Z',
      );
    });

    it('un aviso de medianoche no se corre al dia anterior', async () => {
      // Con la hora del contenedor (UTC), las 00:00 del 20 serian las 7 p.m.
      // del 19 en Colombia: el cliente recibiria el aviso un dia antes.
      await service.programar({ ...BASE, fecha: '2026-12-20', hora: 0 });

      const [{ data }] = prisma.recordatorioProgramado.create.mock.calls[0] as [
        { data: { programadoPara: Date } },
      ];
      expect(data.programadoPara.toISOString()).toBe(
        '2026-12-20T05:00:00.000Z',
      );
    });

    it('una hora imposible cae en la de por defecto', async () => {
      await service.programar({ ...BASE, fecha: '2026-12-20', hora: 99 });

      const [{ data }] = prisma.recordatorioProgramado.create.mock.calls[0] as [
        { data: { programadoPara: Date } },
      ];
      expect(data.programadoPara.toISOString()).toBe(
        '2026-12-20T13:00:00.000Z',
      );
    });
  });

  describe('no se programan duplicados', () => {
    it('programar dos veces el mismo asunto no crea un segundo aviso', async () => {
      const yaExistia = fila();
      prisma.recordatorioProgramado.create.mockRejectedValueOnce(
        errorDeUnico(),
      );
      prisma.recordatorioProgramado.findUniqueOrThrow.mockResolvedValue(
        yaExistia,
      );

      const resultado = await service.programar({
        ...BASE,
        fecha: '2026-12-20',
      });

      expect(resultado.programado).toBe(false);
      expect(resultado.recordatorio).toBe(yaExistia);
    });

    it('que ya estuviera programado no es un error para quien programa', async () => {
      prisma.recordatorioProgramado.create.mockRejectedValueOnce(
        errorDeUnico(),
      );
      prisma.recordatorioProgramado.findUniqueOrThrow.mockResolvedValue(fila());

      // Si esto lanzara, el servicio que programa tendria que envolver cada
      // llamada en un try/catch, y basta con que uno se olvide para que un
      // recordatorio tumbe el proceso que lo programaba.
      await expect(
        service.programar({ ...BASE, fecha: '2026-12-20' }),
      ).resolves.toBeDefined();
    });

    it('un error que NO es de duplicado si sube', async () => {
      prisma.recordatorioProgramado.create.mockRejectedValueOnce(
        new Error('se cayo la base'),
      );

      await expect(
        service.programar({ ...BASE, fecha: '2026-12-20' }),
      ).rejects.toThrow('se cayo la base');
    });
  });

  describe('lo que toca enviar', () => {
    it('pide solo lo pendiente que ya llego a su hora', async () => {
      const ahora = new Date('2026-12-20T14:00:00.000Z');

      await service.pendientes(ahora);

      const [{ where }] = prisma.recordatorioProgramado.findMany.mock
        .calls[0] as [{ where: Record<string, unknown> }];
      expect(where).toMatchObject({
        estado: 'PENDIENTE',
        programadoPara: { lte: ahora },
      });
    });

    it('no entrega lo que ya agoto sus intentos', async () => {
      await service.pendientes(new Date());

      const [{ where }] = prisma.recordatorioProgramado.findMany.mock
        .calls[0] as [{ where: { intentos: { lt: number } } }];
      expect(where.intentos).toEqual({ lt: MAX_INTENTOS });
    });

    it('un fallo reciente espera antes de volver a intentarse', async () => {
      // Reintentar en el acto contra un proveedor que se acaba de caer solo
      // gasta la cuota y vuelve a fallar.
      const haceUnMinuto = new Date('2026-12-20T13:59:00.000Z');
      prisma.recordatorioProgramado.findMany.mockResolvedValue([
        fila({ intentos: 1, updatedAt: haceUnMinuto }),
      ]);

      const pendientes = await service.pendientes(
        new Date('2026-12-20T14:00:00.000Z'),
      );

      expect(pendientes).toHaveLength(0);
    });

    it('cumplida la espera, vuelve a la cola', async () => {
      const haceDiezMinutos = new Date('2026-12-20T13:50:00.000Z');
      prisma.recordatorioProgramado.findMany.mockResolvedValue([
        fila({ intentos: 1, updatedAt: haceDiezMinutos }),
      ]);

      const pendientes = await service.pendientes(
        new Date('2026-12-20T14:00:00.000Z'),
      );

      expect(pendientes).toHaveLength(1);
    });

    it('lo que nunca se ha intentado sale sin esperar nada', async () => {
      prisma.recordatorioProgramado.findMany.mockResolvedValue([
        fila({ intentos: 0 }),
      ]);

      const pendientes = await service.pendientes(new Date());

      expect(pendientes).toHaveLength(1);
    });

    it('recupera lo atrasado: no filtra por "los de hoy"', async () => {
      // Un motor caido dos dias tiene que recuperar lo que no salio, no
      // perderlo. Por eso la condicion es "ya vencio", no "vence hoy".
      const ahora = new Date('2026-12-22T14:00:00.000Z');

      await service.pendientes(ahora);

      const [{ where }] = prisma.recordatorioProgramado.findMany.mock
        .calls[0] as [{ programadoPara?: unknown; where: object }] &
        [{ where: { programadoPara: { lte: Date } } }];
      expect(where.programadoPara.lte).toBe(ahora);
    });
  });

  describe('reintentos y registro de lo enviado', () => {
    it('al confirmar deja constancia de cuando salio y con que wamid', async () => {
      const ahora = new Date('2026-12-20T13:05:00.000Z');

      await service.marcarEnviado('rec-1', 'wamid.abc', ahora);

      const [{ data }] = prisma.recordatorioProgramado.update.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(data).toMatchObject({
        estado: 'ENVIADO',
        enviadoEl: ahora,
        wamid: 'wamid.abc',
        ultimoError: null,
      });
    });

    it('un fallo suma un intento y lo deja pendiente', async () => {
      prisma.recordatorioProgramado.findUniqueOrThrow.mockResolvedValue(
        fila({ intentos: 0 }),
      );

      await service.marcarFallido('rec-1', 'Meta devolvio 503');

      const [{ data }] = prisma.recordatorioProgramado.update.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(data).toMatchObject({
        intentos: 1,
        estado: 'PENDIENTE',
        ultimoError: 'Meta devolvio 503',
      });
    });

    it('al agotar los intentos pasa a FALLIDO y deja de intentarse', async () => {
      prisma.recordatorioProgramado.findUniqueOrThrow.mockResolvedValue(
        fila({ intentos: MAX_INTENTOS - 1 }),
      );

      await service.marcarFallido('rec-1', 'el numero ya no existe');

      const [{ data }] = prisma.recordatorioProgramado.update.mock.calls[0] as [
        { data: { estado: string; intentos: number } },
      ];
      expect(data.estado).toBe('FALLIDO');
      expect(data.intentos).toBe(MAX_INTENTOS);
    });

    it('recorta el motivo para que no reviente la columna', async () => {
      prisma.recordatorioProgramado.findUniqueOrThrow.mockResolvedValue(fila());

      await service.marcarFallido('rec-1', 'x'.repeat(900));

      const [{ data }] = prisma.recordatorioProgramado.update.mock.calls[0] as [
        { data: { ultimoError: string } },
      ];
      expect(data.ultimoError).toHaveLength(500);
    });
  });

  describe('cancelar lo que ya no tiene sentido', () => {
    it('cancela solo lo que sigue pendiente', async () => {
      await service.cancelar('FIADO', 'venta-1');

      const [{ where }] = prisma.recordatorioProgramado.updateMany.mock
        .calls[0] as [{ where: Record<string, unknown> }];
      expect(where).toMatchObject({
        tipo: 'FIADO',
        referenciaId: 'venta-1',
        estado: 'PENDIENTE',
      });
    });

    it('no toca lo ya enviado: es la prueba de que el cliente lo recibio', async () => {
      await service.cancelar('FIADO', 'venta-1');

      const [{ where }] = prisma.recordatorioProgramado.updateMany.mock
        .calls[0] as [{ where: { estado: string } }];
      expect(where.estado).toBe('PENDIENTE');
    });

    it('dice si habia algo que cancelar', async () => {
      prisma.recordatorioProgramado.updateMany.mockResolvedValue({ count: 0 });

      expect(await service.cancelar('FIADO', 'venta-9')).toBe(false);
    });
  });
});
