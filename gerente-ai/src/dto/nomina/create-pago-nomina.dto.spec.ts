import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreatePagoNominaDto } from './create-pago-nomina.dto';
import { UpdatePagoNominaDto } from './update-pago-nomina.dto';
import { QueryPagoNominaDto } from './query-pago-nomina.dto';

describe('DTOs de Nómina', () => {
  const baseValido = {
    nombreTrabajador: 'Carlos Pérez',
    porcentajePago: 50,
    montoExacto: 1200000,
    sedeId: 'sede-uuid-1',
  };

  describe('CreatePagoNominaDto', () => {
    it('debe aceptar un pago de nómina completo y válido', async () => {
      const dto = plainToInstance(CreatePagoNominaDto, baseValido);
      const errores = await validate(dto);
      expect(errores.length).toBe(0);
    });

    it('debe hacer trim a nombreTrabajador y sedeId', async () => {
      const dto = plainToInstance(CreatePagoNominaDto, {
        ...baseValido,
        nombreTrabajador: '  Carlos Pérez  ',
        sedeId: '  sede-uuid-1  ',
      });
      const errores = await validate(dto);
      expect(errores.length).toBe(0);
      expect(dto.nombreTrabajador).toBe('Carlos Pérez');
      expect(dto.sedeId).toBe('sede-uuid-1');
    });

    it('debe aceptar fechaPago en formato ISO válido', async () => {
      const dto = plainToInstance(CreatePagoNominaDto, {
        ...baseValido,
        fechaPago: '2026-11-04T12:00:00.000Z',
      });
      const errores = await validate(dto);
      expect(errores.length).toBe(0);
    });

    describe('Criterio 1: Los 3 campos de la especificación son obligatorios', () => {
      it('debe rechazar si falta el nombre del trabajador', async () => {
        const dto = plainToInstance(CreatePagoNominaDto, {
          ...baseValido,
          nombreTrabajador: undefined,
        });
        const errores = await validate(dto);
        expect(errores.some((e) => e.property === 'nombreTrabajador')).toBe(
          true,
        );
      });

      it('debe rechazar si el nombre del trabajador está vacío o solo tiene espacios', async () => {
        const dto = plainToInstance(CreatePagoNominaDto, {
          ...baseValido,
          nombreTrabajador: '   ',
        });
        const errores = await validate(dto);
        expect(errores.some((e) => e.property === 'nombreTrabajador')).toBe(
          true,
        );
      });

      it('debe rechazar si falta el porcentaje de pago o viene nulo', async () => {
        for (const valor of [undefined, null, '']) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            porcentajePago: valor,
          });
          const errores = await validate(dto);
          expect(errores.some((e) => e.property === 'porcentajePago')).toBe(
            true,
          );
        }
      });

      it('debe rechazar si falta el monto exacto o viene nulo', async () => {
        for (const valor of [undefined, null, '']) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            montoExacto: valor,
          });
          const errores = await validate(dto);
          expect(errores.some((e) => e.property === 'montoExacto')).toBe(true);
        }
      });

      it('debe rechazar si falta sedeId o solo tiene espacios', async () => {
        for (const valor of [undefined, null, '', '   ']) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            sedeId: valor,
          });
          const errores = await validate(dto);
          expect(errores.some((e) => e.property === 'sedeId')).toBe(true);
        }
      });
    });

    describe('Criterio 2: Porcentaje entre 0 y 100; monto > 0', () => {
      it('debe permitir porcentaje de pago igual a 0 y 100 con hasta 2 decimales', async () => {
        for (const porcentaje of [0, 33.33, 100]) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            porcentajePago: porcentaje,
          });
          const errores = await validate(dto);
          expect(errores.length).toBe(0);
        }
      });

      it('debe rechazar porcentaje de pago menor a 0 o mayor a 100', async () => {
        for (const porcentaje of [-0.01, -50, 100.01, 150]) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            porcentajePago: porcentaje,
          });
          const errores = await validate(dto);
          expect(errores.some((e) => e.property === 'porcentajePago')).toBe(
            true,
          );
        }
      });

      it('debe rechazar porcentaje con más de 2 decimales o tipos no numéricos', async () => {
        for (const porcentaje of [
          33.333,
          'abc',
          false,
          true,
          Infinity,
          Number.NaN,
        ]) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            porcentajePago: porcentaje,
          });
          const errores = await validate(dto);
          expect(errores.some((e) => e.property === 'porcentajePago')).toBe(
            true,
          );
        }
      });

      it('debe permitir monto exacto positivo con hasta 2 decimales', async () => {
        for (const monto of [0.01, 1500, 1200000.75]) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            montoExacto: monto,
          });
          const errores = await validate(dto);
          expect(errores.length).toBe(0);
        }
      });

      it('debe rechazar monto exacto igual a 0, negativo, con >2 decimales o no numérico', async () => {
        for (const monto of [
          0,
          -150000,
          100.123,
          'mil',
          true,
          false,
          Infinity,
          Number.NaN,
        ]) {
          const dto = plainToInstance(CreatePagoNominaDto, {
            ...baseValido,
            montoExacto: monto,
          });
          const errores = await validate(dto);
          expect(errores.some((e) => e.property === 'montoExacto')).toBe(true);
        }
      });

      it('debe rechazar fechaPago con formato inválido', async () => {
        const dto = plainToInstance(CreatePagoNominaDto, {
          ...baseValido,
          fechaPago: 'no-es-una-fecha',
        });
        const errores = await validate(dto);
        expect(errores.some((e) => e.property === 'fechaPago')).toBe(true);
      });
    });
  });

  describe('UpdatePagoNominaDto', () => {
    it('debe permitir actualización parcial con campos válidos', async () => {
      const dto = plainToInstance(UpdatePagoNominaDto, {
        montoExacto: 950000,
      });
      const errores = await validate(dto);
      expect(errores.length).toBe(0);
    });

    it('debe rechazar nombreTrabajador vacío en actualización', async () => {
      const dto = plainToInstance(UpdatePagoNominaDto, {
        nombreTrabajador: '   ',
      });
      const errores = await validate(dto);
      expect(errores.some((e) => e.property === 'nombreTrabajador')).toBe(true);
    });

    it('debe rechazar porcentajePago fuera de rango o montoExacto <= 0 en actualización', async () => {
      const dto = plainToInstance(UpdatePagoNominaDto, {
        porcentajePago: 120,
        montoExacto: 0,
      });
      const errores = await validate(dto);
      expect(errores.some((e) => e.property === 'porcentajePago')).toBe(true);
      expect(errores.some((e) => e.property === 'montoExacto')).toBe(true);
    });
  });

  describe('QueryPagoNominaDto', () => {
    it('debe aceptar consulta vacía o con filtros válidos y hacer trim', async () => {
      const dto = plainToInstance(QueryPagoNominaDto, {
        sedeId: 'sede-1',
        trabajador: '  Carlos  ',
        fechaInicio: '2026-11-01',
        fechaFin: '2026-11-30',
      });
      const errores = await validate(dto);
      expect(errores.length).toBe(0);
      expect(dto.trabajador).toBe('Carlos');
    });

    it('debe rechazar fechas de consulta con formato inválido', async () => {
      const dto = plainToInstance(QueryPagoNominaDto, {
        fechaInicio: 'fecha-invalida',
        fechaFin: '31/11/2026',
      });
      const errores = await validate(dto);
      expect(errores.some((e) => e.property === 'fechaInicio')).toBe(true);
      expect(errores.some((e) => e.property === 'fechaFin')).toBe(true);
    });
  });
});
