BEGIN;
ALTER TABLE inscripciones ADD COLUMN IF NOT EXISTS revisado BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE inscripciones ADD COLUMN IF NOT EXISTS revisado_en TIMESTAMPTZ;
ALTER TABLE inscripciones ADD COLUMN IF NOT EXISTS revisado_por BIGINT REFERENCES usuarios(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS inscripciones_revisadas_fecha ON inscripciones(revisado_en, id)
 WHERE revisado = true AND eliminado_en IS NULL;
COMMIT;
