-- Datos adicionales del layout. Una fila por inscripción nueva; las anteriores permanecen intactas.
BEGIN;
CREATE TABLE IF NOT EXISTS datos_refuerzo_inscripcion (
 inscripcion_id BIGINT PRIMARY KEY REFERENCES inscripciones(id) ON DELETE CASCADE,
 fecha_nacimiento DATE,
 sexo VARCHAR(24),
 nacionalidad VARCHAR(100),
 calle VARCHAR(150),
 numero_exterior VARCHAR(20) NOT NULL,
 numero_interior VARCHAR(20),
 colonia VARCHAR(150),
 codigo_postal VARCHAR(5) CHECK (codigo_postal IS NULL OR codigo_postal ~ '^[0-9]{5}$'),
 municipio VARCHAR(120),
 estado VARCHAR(120),
 clave_elector VARCHAR(18) CHECK (clave_elector IS NULL OR clave_elector ~ '^[A-Z0-9]{18}$'),
 anio_registro_ine SMALLINT,
 anio_vencimiento_ine SMALLINT,
 lugar_nacimiento VARCHAR(150),
 telefono_fijo VARCHAR(10) CHECK (telefono_fijo IS NULL OR telefono_fijo ~ '^[0-9]{10}$'),
 facebook VARCHAR(200),
 instagram VARCHAR(200),
 twitter VARCHAR(200),
 tiktok VARCHAR(200),
 entidad_ine VARCHAR(120) NOT NULL,
 datos_bancarios_cifrados TEXT NOT NULL CHECK (datos_bancarios_cifrados LIKE 'v1:%'),
 creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMIT;
