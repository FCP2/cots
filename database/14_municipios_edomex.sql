CREATE TABLE IF NOT EXISTS municipios_edomex (
 id SMALLINT PRIMARY KEY CHECK (id BETWEEN 1 AND 125),
 clave CHAR(3) NOT NULL UNIQUE,
 nombre VARCHAR(160) NOT NULL,
 poligono TEXT NOT NULL
);
ALTER TABLE inscripciones ADD COLUMN IF NOT EXISTS id_municipio SMALLINT REFERENCES municipios_edomex(id);
CREATE INDEX IF NOT EXISTS inscripciones_id_municipio ON inscripciones(id_municipio) WHERE eliminado_en IS NULL;
