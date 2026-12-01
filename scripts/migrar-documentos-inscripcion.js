'use strict';
require('dotenv').config();
const fs=require('node:fs/promises'),path=require('node:path');
const {pool}=require('../config/database');
(async()=>{
 let c;
 try{
  c=await pool.connect();
  if(!process.argv.includes('--check'))await c.query(await fs.readFile(path.join(__dirname,'../database/15_documentos_inscripcion.sql'),'utf8'));
  const {rows}=await c.query("SELECT to_regclass('documentos_inscripcion') IS NOT NULL AS instalada");
  if(!rows[0].instalada)throw Error('Falta aplicar la migración 15.');
  console.log('Tabla de documentos instalada; inscripciones existentes intactas.');
 }finally{c?.release();await pool.end();}
})().catch(e=>{console.error('Error al migrar documentos:',e.message);process.exitCode=1;});
