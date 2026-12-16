import { InternalServerErrorException } from '@nestjs/common';

import { CifradoService } from './cifrado.service';

/**
 * SCRUM-56: el cifrado de datos sensibles en reposo.
 *
 * Lo que se prueba aqui es lo que distingue un cifrado util de uno decorativo:
 * que el texto guardado no se parezca al original, que dos veces el mismo dato
 * no produzcan el mismo cifrado —si lo hicieran, bastaria comparar filas para
 * saber quien gana lo mismo—, y que un dato manipulado falle en vez de
 * descifrarse como basura.
 */

const CLAVE = 'a'.repeat(64);
const OTRA_CLAVE = 'b'.repeat(64);

describe('CifradoService', () => {
  let cifrado: CifradoService;
  /**
   * Jest reutiliza el proceso entre archivos de prueba, asi que borrar la
   * variable al terminar dejaba sin clave a los specs que corrian despues en
   * el mismo worker. Se guarda lo que hubiera y se devuelve tal cual.
   */
  const claveOriginal = process.env.DATOS_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.DATOS_ENCRYPTION_KEY = CLAVE;
    cifrado = new CifradoService();
  });

  afterEach(() => {
    if (claveOriginal === undefined) {
      delete process.env.DATOS_ENCRYPTION_KEY;
    } else {
      process.env.DATOS_ENCRYPTION_KEY = claveOriginal;
    }
  });

  it('lo cifrado no se parece al original', () => {
    const cifrada = cifrado.cifrar('María Gómez');

    expect(cifrada).not.toContain('María');
    expect(cifrada).not.toBe('María Gómez');
  });

  it('lo que se cifra se recupera igual', () => {
    expect(cifrado.descifrar(cifrado.cifrar('María Gómez'))).toBe(
      'María Gómez',
    );
  });

  it('el mismo dato cifrado dos veces da resultados distintos', () => {
    // Si fuera determinista, dos sueldos iguales se verian iguales en la base
    // y bastaria comparar filas para deducir quien gana cuanto, sin descifrar
    // nada.
    expect(cifrado.cifrar('1800000')).not.toBe(cifrado.cifrar('1800000'));
  });

  it('los numeros conservan su valor exacto', () => {
    expect(cifrado.descifrarNumero(cifrado.cifrarNumero(1_800_000))).toBe(
      1_800_000,
    );
    expect(cifrado.descifrarNumero(cifrado.cifrarNumero(12.5))).toBe(12.5);
    expect(cifrado.descifrarNumero(cifrado.cifrarNumero(0))).toBe(0);
  });

  it('un dato manipulado no se descifra a medias: falla', () => {
    // Es lo que aporta GCM sobre un cifrado sin autenticar. Sin el tag,
    // alguien con escritura en la base podria cambiar un sueldo y el sistema
    // leeria el resultado sin enterarse.
    const cifrada = cifrado.cifrar('1800000');
    const [iv, tag, texto] = cifrada.split(':');
    const manipulada = [iv, tag, texto.replace(/.$/, '0')].join(':');

    expect(() => cifrado.descifrar(manipulada)).toThrow(
      InternalServerErrorException,
    );
  });

  it('con otra clave no se puede leer', () => {
    const cifrada = cifrado.cifrar('María Gómez');

    process.env.DATOS_ENCRYPTION_KEY = OTRA_CLAVE;
    const otro = new CifradoService();

    expect(() => otro.descifrar(cifrada)).toThrow(InternalServerErrorException);
  });

  it('lo que viene en claro de antes se devuelve tal cual', () => {
    // Las filas anteriores al cifrado no se pueden convertir en SQL, asi que
    // tienen que seguir leyendose mientras nadie las toque.
    expect(cifrado.descifrar('María Gómez')).toBe('María Gómez');
    expect(cifrado.descifrarNumero('1800000')).toBe(1_800_000);
  });

  it('distingue lo cifrado de lo que no lo esta', () => {
    expect(cifrado.estaCifrado(cifrado.cifrar('x'))).toBe(true);
    expect(cifrado.estaCifrado('María Gómez')).toBe(false);
    expect(cifrado.estaCifrado('1800000')).toBe(false);
  });

  it('un valor ilegible se lee como 0, no como NaN', () => {
    // Un NaN se propaga sin ruido por las sumas y aparece tres pantallas
    // despues, cuando ya nadie sabe de donde salio.
    expect(cifrado.descifrarNumero('no es un numero')).toBe(0);
  });

  describe('sin clave configurada', () => {
    it('falla al cifrar, con un mensaje que no la revela', () => {
      delete process.env.DATOS_ENCRYPTION_KEY;
      const sinClave = new CifradoService();

      expect(() => sinClave.cifrar('x')).toThrow(
        'La configuración de cifrado de datos es inválida',
      );
    });

    it('una clave de largo equivocado tampoco sirve', () => {
      process.env.DATOS_ENCRYPTION_KEY = 'abc123';
      const corta = new CifradoService();

      expect(() => corta.cifrar('x')).toThrow(InternalServerErrorException);
    });

    it('una clave que no es hexadecimal tampoco', () => {
      process.env.DATOS_ENCRYPTION_KEY = 'z'.repeat(64);
      const invalida = new CifradoService();

      expect(() => invalida.cifrar('x')).toThrow(InternalServerErrorException);
    });
  });
});
