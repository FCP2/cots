'use strict';
require('dotenv').config();
const {pool}=require('../config/database');

const desde='2026-11-26T06:00:00.000Z';
const hasta='2026-11-28T06:00:00.000Z';
const version='recuperado_26_27_nov_2026';
const aplicar=process.argv.includes('--aplicar');

async function main(){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  const {rows}=await c.query(`SELECT (s.creado_en AT TIME ZONE 'America/Mexico_City')::date AS dia,
   COALESCE(s.version_captura,'(sin identificador)') AS version,
   count(*)::int AS total,count(f.inscripcion_id)::int AS con_ficha,
   count(a.inscripcion_id)::int AS con_refuerzo
   FROM inscripciones s
   LEFT JOIN fichas_curriculares f ON f.inscripcion_id=s.id
   LEFT JOIN datos_refuerzo_inscripcion a ON a.inscripcion_id=s.id
   WHERE s.creado_en >= $1::timestamptz AND s.creado_en < $2::timestamptz
    AND s.eliminado_en IS NULL
   GROUP BY 1,2 ORDER BY 1,2`,[desde,hasta]);
  console.table(rows);
  const pendientes=rows.filter(x=>x.version==='(sin identificador)').reduce((sum,x)=>sum+x.total,0);
  if(rows.some(x=>x.version==='(sin identificador)'&&x.con_ficha!==x.total))
   throw Error('Hay registros sin ficha curricular. Se canceló la recuperación para evitar clasificarlos incorrectamente.');
  if(!aplicar||!pendientes){await c.query('ROLLBACK');console.log(aplicar?'No hay registros pendientes.':'Vista previa: no se modificó ningún registro.');return;}
  const updated=await c.query(`UPDATE inscripciones SET version_captura=$3
   WHERE creado_en >= $1::timestamptz AND creado_en < $2::timestamptz
    AND eliminado_en IS NULL AND version_captura IS NULL RETURNING id`,[desde,hasta,version]);
  if(updated.rowCount!==pendientes)throw Error('El total cambió durante la operación. Se canceló la actualización.');
  await c.query(`INSERT INTO auditoria(usuario_id,accion,entidad,entidad_id,detalle)
   VALUES(NULL,'RECUPERAR_IDENTIFICADOR','inscripciones',NULL,
    jsonb_build_object('desde',$1::text,'hasta',$2::text,'version',$3::text,'total',$4::int))`,
   [desde,hasta,version,updated.rowCount]);
  await c.query('COMMIT');
  console.log(`Actualizados ${updated.rowCount} registros. No se cambiaron otros datos.`);
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}
 finally{c.release();await pool.end();}
}
main().catch(e=>{console.error('No se pudo completar:',e.code||e.message);process.exitCode=1;});
