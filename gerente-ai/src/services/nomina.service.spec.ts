import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NominaService } from './nomina.service';
import { PrismaService } from './prisma.service';
import { NegociosService } from './negocios.service';
import { CreatePagoNominaDto } from '../dto/nomina/create-pago-nomina.dto';
import { UpdatePagoNominaDto } from '../dto/nomina/update-pago-nomina.dto';

type MockFn = jest.Mock;

interface MockPrisma {
  sede: { findUnique: MockFn };
  pagoNomina: {
    create: MockFn;
    findMany: MockFn;
    findUnique: MockFn;
    update: MockFn;
    delete: MockFn;
  };
}

describe('NominaService', () => {
  let service: NominaService;
  let prisma: MockPrisma;
  let negociosService: {
    verificarAccesoSede: MockFn;
    filtroDeSedes: MockFn;
  };

  const sedeMock = {
    id: 'sede-1',
    negocioId: 'negocio-1',
    nombre: 'Sede Principal',
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };

  beforeEach(() => {
    prisma = {
      sede: {
        findUnique: jest.fn().mockResolvedValue(sedeMock),
      },
      pagoNomina: {
        create: jest
          .fn()
          .mockImplementation(
            ({ data }: { data: Prisma.PagoNominaUncheckedCreateInput }) =>
              Promise.resolve({
                id: 'pago-1',
                ...data,
                fechaPago: data.fechaPago || new Date('2026-11-04T12:00:00Z'),
                createdAt: new Date('2026-11-04T12:00:00Z'),
                updatedAt: new Date('2026-11-04T12:00:00Z'),
              }),
          ),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        update: jest
          .fn()
          .mockImplementation(
            ({
              where,
              data,
            }: {
              where: { id: string };
              data: Prisma.PagoNominaUpdateInput;
            }) =>
              Promise.resolve({
                id: where.id,
                nombreTrabajador: 'María Gómez',
                porcentajePago: new Prisma.Decimal(75),
                montoExacto: new Prisma.Decimal(1800000),
                fechaPago: new Date('2026-11-04T12:00:00Z'),
                sedeId: 'sede-1',
                ...data,
              }),
          ),
        delete: jest.fn().mockResolvedValue({ id: 'pago-1' }),
      },
    };

    negociosService = {
      verificarAccesoSede: jest.fn().mockResolvedValue(undefined),
      filtroDeSedes: jest.fn().mockResolvedValue({ in: ['sede-1'] }),
    };

    service = new NominaService(
      prisma as unknown as PrismaService,
      negociosService as unknown as NegociosService,
    );
  });

  describe('Registro de pagos de nómina', () => {
    it('debe registrar un pago de nómina cuando los 3 campos son válidos y hacer trim al nombre', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: '  María Gómez  ',
        porcentajePago: 75,
        montoExacto: 1800000,
        sedeId: 'sede-1',
      };

      const resultado = await service.create('user-1', 'CLIENTE', dto);

      expect(resultado).toBeDefined();
      expect(resultado.nombreTrabajador).toBe('María Gómez');
      expect(prisma.pagoNomina.create).toHaveBeenCalledTimes(1);
      const callData = (
        prisma.pagoNomina.create.mock.calls[0] as [
          { data: Prisma.PagoNominaUncheckedCreateInput },
        ]
      )[0].data;
      expect(callData.nombreTrabajador).toBe('María Gómez');
      expect(callData.porcentajePago).toBeInstanceOf(Prisma.Decimal);
      expect(Number(callData.porcentajePago)).toBe(75);
      expect(callData.montoExacto).toBeInstanceOf(Prisma.Decimal);
      expect(Number(callData.montoExacto)).toBe(1800000);
      expect(callData.sedeId).toBe('sede-1');
      expect(negociosService.verificarAccesoSede).toHaveBeenCalledWith(
        'user-1',
        sedeMock,
        'CLIENTE',
        { escritura: true },
      );
    });

    it('debe persistir la fechaPago explícita cuando se envía', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: 'María Gómez',
        porcentajePago: 40,
        montoExacto: 900000,
        fechaPago: '2026-10-30T12:00:00.000Z',
        sedeId: 'sede-1',
      };

      await service.create('user-1', 'CLIENTE', dto);

      const callData = (
        prisma.pagoNomina.create.mock.calls[0] as [
          { data: Prisma.PagoNominaUncheckedCreateInput },
        ]
      )[0].data;
      expect(callData.fechaPago).toEqual(new Date('2026-10-30T12:00:00.000Z'));
    });

    it('debe rechazar con NotFoundException si la sede no existe y no guardar', async () => {
      prisma.sede.findUnique.mockResolvedValue(null);

      await expect(
        service.create('user-1', 'CLIENTE', {
          nombreTrabajador: 'María Gómez',
          porcentajePago: 50,
          montoExacto: 500000,
          sedeId: 'sede-inexistente',
        }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.pagoNomina.create).not.toHaveBeenCalled();
    });
  });

  describe('Validaciones de campos obligatorios y rangos', () => {
    it('debe rechazar la creación si falta el nombre del trabajador', async () => {
      const dto = {
        porcentajePago: 75,
        montoExacto: 1800000,
        sedeId: 'sede-1',
      } as unknown as CreatePagoNominaDto;

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe rechazar la creación si el nombre del trabajador está compuesto solo de espacios', async () => {
      const dto: CreatePagoNominaDto = {
        nombreTrabajador: '    ',
        porcentajePago: 75,
        montoExacto: 1800000,
        sedeId: 'sede-1',
      };

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe rechazar la creación si falta el porcentaje de pago', async () => {
      const dto = {
        nombreTrabajador: 'María Gómez',
        montoExacto: 1800000,
        sedeId: 'sede-1',
      } as unknown as CreatePagoNominaDto;

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe rechazar la creación si falta el monto exacto', async () => {
      const dto = {
        nombreTrabajador: 'María Gómez',
        porcentajePago: 75,
        sedeId: 'sede-1',
      } as unknown as CreatePagoNominaDto;

      await expect(service.create('user-1', 'CLIENTE', dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe rechazar si falta la sede o viene vacía', async () => {
      await expect(
        service.create('user-1', 'CLIENTE', {
          nombreTrabajador: 'María Gómez',
          porcentajePago: 50,
          montoExacto: 500000,
          sedeId: '   ',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe aceptar porcentaje de pago 0 y 100', async () => {
      const dto1: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: 0,
        montoExacto: 500000,
        sedeId: 'sede-1',
      };
      const dto2: CreatePagoNominaDto = {
        nombreTrabajador: 'Juan',
        porcentajePago: 100,
        montoExacto: 500000,
        sedeId: 'sede-1',
      };

      await expect(
        service.create('user-1', 'CLIENTE', dto1),
      ).resolves.toBeDefined();
      await expect(
        service.create('user-1', 'CLIENTE', dto2),
      ).resolves.toBeDefined();
    });

    it('debe rechazar porcentaje de pago menor a 0, mayor a 100, NaN o Infinity', async () => {
      for (const porcentajePago of [-1, 100.5, Number.NaN, Infinity]) {
        await expect(
          service.create('user-1', 'CLIENTE', {
            nombreTrabajador: 'Juan',
            porcentajePago,
            montoExacto: 500000,
            sedeId: 'sede-1',
          }),
        ).rejects.toThrow(
          'El porcentaje de pago debe ser un número entre 0 y 100',
        );
      }
    });

    it('debe rechazar monto exacto igual a 0, negativo, NaN o Infinity', async () => {
      for (const montoExacto of [0, -1000, Number.NaN, Infinity]) {
        await expect(
          service.create('user-1', 'CLIENTE', {
            nombreTrabajador: 'Juan',
            porcentajePago: 50,
            montoExacto,
            sedeId: 'sede-1',
          }),
        ).rejects.toThrow('El monto exacto debe ser un número mayor a 0');
      }
    });

    it('debe rechazar fechaPago inválida al crear', async () => {
      await expect(
        service.create('user-1', 'CLIENTE', {
          nombreTrabajador: 'Juan',
          porcentajePago: 50,
          montoExacto: 500000,
          fechaPago: 'fecha-invalida',
          sedeId: 'sede-1',
        }),
      ).rejects.toThrow('La fecha de pago no es válida');
    });
  });

  describe('Consulta de pagos registrados', () => {
    it('debe consultar todos los pagos con filtro de sedes visibles ordenados por fecha descendente', async () => {
      const mockPagos = [
        {
          id: 'pago-1',
          nombreTrabajador: 'Carlos Pérez',
          porcentajePago: new Prisma.Decimal(50),
          montoExacto: new Prisma.Decimal(1000000),
          fechaPago: new Date(),
        },
      ];
      prisma.pagoNomina.findMany.mockResolvedValue(mockPagos);

      const res = await service.findAll('user-1', 'CLIENTE', {
        sedeId: 'sede-1',
      });

      expect(res).toEqual(mockPagos);
      expect(negociosService.filtroDeSedes).toHaveBeenCalledWith(
        'user-1',
        'CLIENTE',
        'sede-1',
      );
      expect(prisma.pagoNomina.findMany).toHaveBeenCalledWith({
        where: { sedeId: { in: ['sede-1'] } },
        orderBy: { fechaPago: 'desc' },
      });
    });

    it('debe filtrar los pagos por trabajador o nombreTrabajador de forma insensible a mayúsculas', async () => {
      await service.findAll('user-1', 'CLIENTE', {
        sedeId: 'sede-1',
        trabajador: '  carlos  ',
      });

      expect(prisma.pagoNomina.findMany).toHaveBeenCalledWith({
        where: {
          sedeId: { in: ['sede-1'] },
          nombreTrabajador: { contains: 'carlos', mode: 'insensitive' },
        },
        orderBy: { fechaPago: 'desc' },
      });

      await service.findAll('user-1', 'CLIENTE', {
        nombreTrabajador: 'María',
      });

      expect(prisma.pagoNomina.findMany).toHaveBeenLastCalledWith({
        where: {
          sedeId: { in: ['sede-1'] },
          nombreTrabajador: { contains: 'María', mode: 'insensitive' },
        },
        orderBy: { fechaPago: 'desc' },
      });
    });

    it('debe filtrar por rango de fechas incluyendo todo el día final cuando fechaFin es YYYY-MM-DD', async () => {
      await service.findAll('user-1', 'CLIENTE', {
        fechaInicio: '2026-11-01',
        fechaFin: '2026-11-30',
      });

      expect(prisma.pagoNomina.findMany).toHaveBeenCalledWith({
        where: {
          sedeId: { in: ['sede-1'] },
          fechaPago: {
            gte: new Date('2026-11-01'),
            lte: new Date('2026-11-30T23:59:59.999Z'),
          },
        },
        orderBy: { fechaPago: 'desc' },
      });
    });

    it('debe rechazar fechas inválidas o fechaInicio mayor a fechaFin en findAll', async () => {
      await expect(
        service.findAll('user-1', 'CLIENTE', { fechaInicio: 'invalida' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.findAll('user-1', 'CLIENTE', { fechaFin: 'invalida' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.findAll('user-1', 'CLIENTE', {
          fechaInicio: '2026-12-10',
          fechaFin: '2026-12-01',
        }),
      ).rejects.toThrow(
        'La fecha de inicio no puede ser mayor a la fecha de fin',
      );
    });

    it('debe consultar directamente mediante findByTrabajador y rechazar nombre vacío', async () => {
      await service.findByTrabajador(
        'user-1',
        'CLIENTE',
        'Ana Torres',
        'sede-1',
      );

      expect(prisma.pagoNomina.findMany).toHaveBeenCalledWith({
        where: {
          sedeId: { in: ['sede-1'] },
          nombreTrabajador: { contains: 'Ana Torres', mode: 'insensitive' },
        },
        orderBy: { fechaPago: 'desc' },
      });

      await expect(
        service.findByTrabajador('user-1', 'CLIENTE', '   '),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe consultar un pago individual por id verificando permiso de lectura', async () => {
      const mockPago = {
        id: 'pago-1',
        nombreTrabajador: 'Carlos',
        sedeId: 'sede-1',
      };
      prisma.pagoNomina.findUnique.mockResolvedValue(mockPago);

      const res = await service.findOne('pago-1', 'user-1', 'CLIENTE');

      expect(res).toEqual(mockPago);
      expect(negociosService.verificarAccesoSede).toHaveBeenCalledWith(
        'user-1',
        sedeMock,
        'CLIENTE',
        {},
      );
    });

    it('debe lanzar NotFoundException si el pago o su sede no existen', async () => {
      prisma.pagoNomina.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('pago-inexistente', 'user-1', 'CLIENTE'),
      ).rejects.toThrow(NotFoundException);

      prisma.pagoNomina.findUnique.mockResolvedValue({
        id: 'pago-1',
        sedeId: 'sede-borrada',
      });
      prisma.sede.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('pago-1', 'user-1', 'CLIENTE'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('Actualización y eliminación', () => {
    beforeEach(() => {
      prisma.pagoNomina.findUnique.mockResolvedValue({
        id: 'pago-1',
        nombreTrabajador: 'Carlos',
        porcentajePago: new Prisma.Decimal(50),
        montoExacto: new Prisma.Decimal(1000000),
        sedeId: 'sede-1',
      });
    });

    it('debe actualizar solo los campos válidos enviados verificando permiso de escritura', async () => {
      const dto: UpdatePagoNominaDto = {
        nombreTrabajador: '  Carlos A.  ',
        porcentajePago: 60,
        montoExacto: 1200000,
        fechaPago: '2026-11-05T12:00:00.000Z',
      };

      await service.update('pago-1', 'user-1', 'CLIENTE', dto);

      expect(negociosService.verificarAccesoSede).toHaveBeenCalledWith(
        'user-1',
        sedeMock,
        'CLIENTE',
        { escritura: true },
      );
      expect(prisma.pagoNomina.update).toHaveBeenCalledWith({
        where: { id: 'pago-1' },
        data: {
          nombreTrabajador: 'Carlos A.',
          porcentajePago: new Prisma.Decimal(60),
          montoExacto: new Prisma.Decimal(1200000),
          fechaPago: new Date('2026-11-05T12:00:00.000Z'),
        },
      });
    });

    it('debe rechazar valores inválidos en update', async () => {
      await expect(
        service.update('pago-1', 'user-1', 'CLIENTE', {
          nombreTrabajador: '   ',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.update('pago-1', 'user-1', 'CLIENTE', { porcentajePago: 150 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.update('pago-1', 'user-1', 'CLIENTE', { montoExacto: 0 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.update('pago-1', 'user-1', 'CLIENTE', {
          fechaPago: 'invalida',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe eliminar el pago verificando permiso de escritura', async () => {
      await service.remove('pago-1', 'user-1', 'CLIENTE');

      expect(negociosService.verificarAccesoSede).toHaveBeenCalledWith(
        'user-1',
        sedeMock,
        'CLIENTE',
        { escritura: true },
      );
      expect(prisma.pagoNomina.delete).toHaveBeenCalledWith({
        where: { id: 'pago-1' },
      });
    });
  });

  describe('Verificación de permisos y aislamiento', () => {
    it('no permite crear en una sede donde el usuario carece de permisos de escritura', async () => {
      negociosService.verificarAccesoSede.mockRejectedValue(
        new ForbiddenException('No tienes permisos sobre esta sede'),
      );

      await expect(
        service.create('ajeno', 'CLIENTE', {
          nombreTrabajador: 'Carlos',
          porcentajePago: 40,
          montoExacto: 800000,
          sedeId: 'sede-1',
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.pagoNomina.create).not.toHaveBeenCalled();
    });

    it('no permite consultar, editar ni eliminar un pago de una sede ajena', async () => {
      prisma.pagoNomina.findUnique.mockResolvedValue({
        id: 'pago-1',
        sedeId: 'sede-1',
      });
      negociosService.verificarAccesoSede.mockRejectedValue(
        new ForbiddenException('No tienes permisos sobre esta sede'),
      );

      await expect(
        service.findOne('pago-1', 'ajeno', 'CLIENTE'),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.update('pago-1', 'ajeno', 'CLIENTE', { montoExacto: 500 }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.remove('pago-1', 'ajeno', 'CLIENTE'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.pagoNomina.update).not.toHaveBeenCalled();
      expect(prisma.pagoNomina.delete).not.toHaveBeenCalled();
    });

    it('no permite listar los pagos de una sede ajena cuando se pasa sedeId', async () => {
      negociosService.filtroDeSedes.mockRejectedValue(
        new ForbiddenException('No tienes permisos sobre esta sede'),
      );

      await expect(
        service.findAll('ajeno', 'CLIENTE', { sedeId: 'sede-1' }),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.pagoNomina.findMany).not.toHaveBeenCalled();
    });
  });
});
