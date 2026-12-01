BEGIN;
CREATE TABLE IF NOT EXISTS documentos_inscripcion (
 inscripcion_id BIGINT NOT NULL REFERENCES inscripciones(id) ON DELETE CASCADE,
 tipo VARCHAR(32) NOT NULL CHECK (tipo IN ('ine_frente','ine_reverso','acta_nacimiento','comprobante_domicilio','estado_cuenta','constancia_fiscal','curp_actualizada')),
 archivo VARCHAR(80) NOT NULL,
 bytes INTEGER NOT NULL CHECK (bytes BETWEEN 100 AND 10485760),
 actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(inscripcion_id,tipo)
);
COMMIT;
