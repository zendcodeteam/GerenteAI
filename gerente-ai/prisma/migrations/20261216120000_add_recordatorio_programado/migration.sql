-- Motor de recordatorios programados: la tabla donde viven los avisos de
-- WhatsApp con su hora de salida, su estado y sus intentos.

-- CreateEnum
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'TipoRecordatorio') THEN
    CREATE TYPE "TipoRecordatorio" AS ENUM ('FIADO', 'CUENTA_PROVEEDOR');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EstadoRecordatorio') THEN
    CREATE TYPE "EstadoRecordatorio" AS ENUM (
      'PENDIENTE',
      'ENVIADO',
      'FALLIDO',
      'CANCELADO'
    );
  END IF;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "RecordatorioProgramado" (
    "id" TEXT NOT NULL,
    "tipo" "TipoRecordatorio" NOT NULL,
    "referenciaId" TEXT NOT NULL,
    "sedeId" TEXT NOT NULL,
    "destinatario" TEXT NOT NULL,
    "mensaje" TEXT NOT NULL,
    "programadoPara" TIMESTAMP(3) NOT NULL,
    "estado" "EstadoRecordatorio" NOT NULL DEFAULT 'PENDIENTE',
    "intentos" INTEGER NOT NULL DEFAULT 0,
    "ultimoError" TEXT,
    "enviadoEl" TIMESTAMP(3),
    "wamid" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordatorioProgramado_pkey" PRIMARY KEY ("id")
);

-- Un aviso por asunto: es lo que impide el duplicado cuando el job corre dos
-- veces o cuando alguien vuelve a programar lo mismo.
CREATE UNIQUE INDEX IF NOT EXISTS "RecordatorioProgramado_tipo_referenciaId_key"
    ON "RecordatorioProgramado"("tipo", "referenciaId");

-- La consulta que hace el motor en cada pasada.
CREATE INDEX IF NOT EXISTS "RecordatorioProgramado_estado_programadoPara_idx"
    ON "RecordatorioProgramado"("estado", "programadoPara");

CREATE INDEX IF NOT EXISTS "RecordatorioProgramado_sedeId_estado_idx"
    ON "RecordatorioProgramado"("sedeId", "estado");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'RecordatorioProgramado_sedeId_fkey'
  ) THEN
    ALTER TABLE "RecordatorioProgramado"
      ADD CONSTRAINT "RecordatorioProgramado_sedeId_fkey"
      FOREIGN KEY ("sedeId") REFERENCES "Sede"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Los intentos nunca son negativos. NOT VALID por costumbre de la casa: no
-- hay filas que validar hoy, pero la regla queda escrita en la base y no solo
-- en el servicio.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'check_recordatorio_intentos'
  ) THEN
    ALTER TABLE "RecordatorioProgramado"
      ADD CONSTRAINT check_recordatorio_intentos CHECK ("intentos" >= 0) NOT VALID;
  END IF;
END $$;
