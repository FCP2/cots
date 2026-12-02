BEGIN;
ALTER TABLE documentos_inscripcion ADD COLUMN IF NOT EXISTS creado_en TIMESTAMPTZ;
UPDATE documentos_inscripcion SET creado_en=actualizado_en WHERE creado_en IS NULL;
ALTER TABLE documentos_inscripcion ALTER COLUMN creado_en SET DEFAULT now();
ALTER TABLE documentos_inscripcion ALTER COLUMN creado_en SET NOT NULL;
CREATE INDEX IF NOT EXISTS documentos_inscripcion_creado_en ON documentos_inscripcion(creado_en,inscripcion_id);
COMMIT;
