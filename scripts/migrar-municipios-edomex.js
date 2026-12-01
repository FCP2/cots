'use strict';
require('dotenv').config();
const fs=require('node:fs/promises'),path=require('node:path');
const {pool}=require('../config/database');
(async()=>{
 const municipios=JSON.parse(await fs.readFile(path.join(__dirname,'../public/assests/municipios.json'),'utf8'));
 if(!Array.isArray(municipios)||municipios.length!==125||new Set(municipios.map(m=>m.cve_municipio)).size!==125||
  municipios.some(m=>m.cve_entidad!==15||!/^(?:0[0-9]{2}|1[01][0-9]|12[0-5])$/.test(m.cve_municipio)||
   !String(m.municipio||'').trim()||!String(m.poligono||'').startsWith('MULTIPOLYGON')))
  throw new Error('El archivo de municipios no contiene 125 municipios válidos del Estado de México.');
 const client=await pool.connect();
 try{
  if(process.argv.includes('--check')){
   const {rows}=await client.query(`SELECT to_regclass('municipios_edomex') IS NOT NULL AS instalada`);
   if(!rows[0].instalada)throw new Error('Falta aplicar la migración 14.');
  }else{
   await client.query('BEGIN');
   await client.query(await fs.readFile(path.join(__dirname,'../database/14_municipios_edomex.sql'),'utf8'));
   for(const m of municipios)await client.query(`INSERT INTO municipios_edomex(id,clave,nombre,poligono)
    VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET clave=EXCLUDED.clave,nombre=EXCLUDED.nombre,poligono=EXCLUDED.poligono`,
    [Number(m.cve_municipio),m.cve_municipio,m.municipio.trim(),m.poligono]);
   await client.query('COMMIT');
  }
  const {rows}=await client.query('SELECT count(*)::int AS total FROM municipios_edomex');
  if(rows[0].total!==125)throw new Error(`Se esperaban 125 municipios; hay ${rows[0].total}.`);
  console.log('Catálogo de municipios instalado: 125 nombres y polígonos; inscripciones anteriores intactas.');
 }catch(e){if(!process.argv.includes('--check'))await client.query('ROLLBACK').catch(()=>{});throw e;}
 finally{client.release();await pool.end();}
})().catch(e=>{console.error('Error al migrar municipios:',e.message);process.exitCode=1;});
