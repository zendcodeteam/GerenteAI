import { Injectable, InternalServerErrorException } from '@nestjs/common';
import * as crypto from 'crypto';

/**
 * Cifrado de datos sensibles en reposo.
 *
 * Lo que entra aqui es lo que no deberia poder leerse con acceso a la base:
 * hoy, los datos de nomina —cuanto gana cada trabajador y como se llama—. Un
 * volcado de la base, una copia de seguridad extraviada o un vistazo desde un
 * panel de administracion no deberian revelar los sueldos de nadie.
 *
 * El algoritmo y el formato son los mismos que ya usaba el secreto de MFA en
 * `AuthService`: AES-256-GCM con `iv:authTag:ciphertext` en hexadecimal. Se
 * extrae aqui para que no haya dos implementaciones de lo mismo, que es como
 * empiezan las diferencias que nadie revisa.
 *
 * GCM y no CBC a proposito: el tag de autenticacion detecta si alguien
 * manipulo el dato en la base. Sin el, un atacante con escritura podria
 * cambiar un sueldo y el sistema descifraria basura sin enterarse.
 */

const ALGORITMO = 'aes-256-gcm';
/** 96 bits: el tamaño recomendado para GCM. */
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** AES-256 necesita 32 bytes, o sea 64 caracteres hexadecimales. */
const CLAVE_BYTES = 32;

/** Lo que distingue un valor cifrado de uno en texto plano heredado. */
const FORMATO = /^[0-9a-f]+:[0-9a-f]+:[0-9a-f]*$/;

@Injectable()
export class CifradoService {
  /**
   * La clave, leida una vez y guardada.
   *
   * No se lee en el constructor: si el proceso arranca sin la variable, el
   * fallo tiene que aparecer cuando alguien intente cifrar algo, con un
   * mensaje claro, y no impedir que levante toda la aplicacion por una
   * funcionalidad que quiza nadie use en ese despliegue.
   */
  private clave?: Buffer;

  cifrar(texto: string): string {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITMO, this.obtenerClave(), iv, {
      authTagLength: TAG_BYTES,
    });

    const cifrado = Buffer.concat([
      cipher.update(texto, 'utf8'),
      cipher.final(),
    ]);

    return [
      iv.toString('hex'),
      cipher.getAuthTag().toString('hex'),
      cifrado.toString('hex'),
    ].join(':');
  }

  /**
   * Descifra un valor.
   *
   * Lo que no tenga formato de cifrado se devuelve tal cual. Eso es lo que
   * permite convivir con las filas que se guardaron antes de que esto
   * existiera: se leen en claro y se vuelven a guardar cifradas en cuanto
   * alguien las toca, sin una migracion que tenga que descifrar en SQL —cosa
   * que no se puede hacer—.
   */
  descifrar(valor: string): string {
    if (!this.estaCifrado(valor)) return valor;

    const [ivHex, tagHex, cifradoHex] = valor.split(':');

    try {
      const decipher = crypto.createDecipheriv(
        ALGORITMO,
        this.obtenerClave(),
        Buffer.from(ivHex, 'hex'),
        { authTagLength: TAG_BYTES },
      );
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));

      return Buffer.concat([
        decipher.update(Buffer.from(cifradoHex, 'hex')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      // Clave equivocada o dato manipulado. No se dice cual de las dos cosas
      // ni se devuelve lo que haya: descifrar mal y seguir adelante pondria
      // basura donde deberia ir un sueldo.
      throw new InternalServerErrorException(
        'No fue posible leer un dato cifrado',
      );
    }
  }

  /** ¿Este valor ya esta cifrado, o viene en claro de antes? */
  estaCifrado(valor: string): boolean {
    return FORMATO.test(valor);
  }

  /** Cifra un numero conservando su valor exacto. */
  cifrarNumero(valor: number): string {
    return this.cifrar(String(valor));
  }

  /**
   * Lee un numero cifrado.
   *
   * Devuelve 0 ante un valor ilegible en vez de `NaN`: un NaN se propaga sin
   * ruido por las sumas y aparece tres pantallas despues, cuando ya nadie
   * sabe de donde salio.
   */
  descifrarNumero(valor: string): number {
    const numero = Number(this.descifrar(valor));
    return Number.isFinite(numero) ? numero : 0;
  }

  private obtenerClave(): Buffer {
    if (this.clave) return this.clave;

    const enBruto = process.env.DATOS_ENCRYPTION_KEY?.trim();

    if (!enBruto || !/^[0-9a-fA-F]{64}$/.test(enBruto)) {
      throw new InternalServerErrorException(
        'La configuración de cifrado de datos es inválida',
      );
    }

    const clave = Buffer.from(enBruto, 'hex');

    if (clave.length !== CLAVE_BYTES) {
      throw new InternalServerErrorException(
        'La configuración de cifrado de datos es inválida',
      );
    }

    this.clave = clave;
    return clave;
  }
}
