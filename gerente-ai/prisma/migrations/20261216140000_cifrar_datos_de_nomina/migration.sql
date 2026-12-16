-- Cifrado en reposo de los datos de nomina.
--
-- Los montos pasan de Decimal a texto porque un numero cifrado ya no es un
-- numero. No se pierde nada consultable: la nomina nunca se suma ni se ordena
-- por monto en SQL, solo se filtra por fecha.
--
-- Las filas que ya existen NO se cifran aqui: cifrar requiere la clave de la
-- aplicacion y SQL no la tiene. Se convierten a texto tal cual y el servicio
-- las reconoce como heredadas —las lee en claro y las guarda cifradas la
-- primera vez que alguien las toca—. Es la unica forma de hacer esto sin
-- perder datos ni meter la clave en una migracion.

ALTER TABLE "PagoNomina"
  ALTER COLUMN "porcentajePago" TYPE TEXT USING "porcentajePago"::text,
  ALTER COLUMN "montoExacto" TYPE TEXT USING "montoExacto"::text;

-- Buscar por nombre sobre texto cifrado no da resultados, asi que el indice
-- solo ocupaba espacio y ralentizaba las escrituras. El filtro por trabajador
-- ahora se resuelve en la aplicacion, despues de descifrar.
DROP INDEX IF EXISTS "PagoNomina_sedeId_nombreTrabajador_idx";
DROP INDEX IF EXISTS "PagoNomina_nombreTrabajador_idx";
