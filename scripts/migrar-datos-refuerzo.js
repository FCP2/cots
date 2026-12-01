'use strict';
require('dotenv').config();
const fs=require('node:fs/promises'),path=require('node:path');
const {pool}=require('../config/database');
(async()=>{
 let c;
 try{
  c=await pool.connect();
  if(!process.argv.includes('--check')){
   await c.query(await fs.readFile(path.join(__dirname,'../database/13_datos_refuerzo.sql'),'utf8'));
   console.log('Migración 13 aplicada. Inscripciones existentes sin cambios.');
  }
  const {rows}=await c.query(`SELECT to_regclass('datos_refuerzo_inscripcion') IS NOT NULL AS instalada`);
  console.log('Tabla de refuerzo instalada:',rows[0].instalada);
  if(!rows[0].instalada)process.exitCode=1;
 }finally{c?.release();await pool.end();}
})().catch(e=>{console.error('Error al migrar:',e.message);process.exitCode=1;});
