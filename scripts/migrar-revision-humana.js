'use strict';
require('dotenv').config();
const fs=require('node:fs/promises');
const path=require('node:path');
const {pool}=require('../config/database');
(async()=>{
 const c=await pool.connect();
 try{
  if(!process.argv.includes('--check'))await c.query(await fs.readFile(path.join(__dirname,'../database/17_revision_humana.sql'),'utf8'));
  const {rows}=await c.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE revisado)::int AS revisados FROM inscripciones`);
  console.log('Revisión humana lista. Registros existentes conservados.');console.table(rows);
 }finally{c.release();await pool.end();}
})().catch(e=>{console.error('Error al migrar revisión:',e.message);process.exitCode=1;});
