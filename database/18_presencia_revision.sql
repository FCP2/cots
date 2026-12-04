BEGIN;
CREATE TABLE IF NOT EXISTS presencia_revision_admin (
 usuario_id BIGINT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
 pestana_id UUID NOT NULL,
 inscripcion_id BIGINT NOT NULL REFERENCES inscripciones(id) ON DELETE CASCADE,
 actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(usuario_id,pestana_id)
);
CREATE INDEX IF NOT EXISTS presencia_revision_admin_activa ON presencia_revision_admin(actualizado_en DESC);
CREATE INDEX IF NOT EXISTS auditoria_revision_inscripcion ON auditoria(entidad_id,creado_en DESC,id DESC)
 WHERE entidad='inscripciones' AND accion IN
 ('APROBAR_REVISION','REABRIR_REVISION','REVOCAR_DOCUMENTO','REEMPLAZAR_DOCUMENTO','AGREGAR_DOCUMENTO');
COMMIT;
