'use strict';
require('dotenv').config();
const fs=require('node:fs/promises');
const path=require('node:path');
const {pool}=require('../config/database');
(async()=>{
 const c=await pool.connect();
 try{
  if(!process.argv.includes('--check'))
   await c.query(await fs.readFile(path.join(__dirname,'../database/16_cortes_documentos.sql'),'utf8'));
  const {rows}=await c.query(`SELECT EXISTS(
   SELECT 1 FROM information_schema.columns
   WHERE table_name='documentos_inscripcion' AND column_name='creado_en') AS instalada`);
  if(!rows[0].instalada)throw Error('Falta la migración de cortes de documentos.');
  const resumen=await c.query(`SELECT count(*)::int AS archivos,
   count(DISTINCT inscripcion_id)::int AS registros,
   min(creado_en) AS primer_archivo,max(creado_en) AS ultimo_archivo
   FROM documentos_inscripcion`);
  console.log('Cortes de documentos listos; registros y archivos existentes intactos.');
  console.table(resumen.rows);
 }finally{c.release();await pool.end();}
})().catch(e=>{console.error('Error al migrar cortes:',e.message);process.exitCode=1;});
