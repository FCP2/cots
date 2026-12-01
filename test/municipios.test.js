'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {pool}=require('../config/database');
const router=require('../routes/publico');

test('catálogo tiene 125 IDs únicos y conserva un polígono por municipio',()=>{
 const items=JSON.parse(fs.readFileSync(path.join(__dirname,'../public/assests/municipios.json'),'utf8'));
 assert.equal(items.length,125);
 assert.deepEqual(items.map(m=>Number(m.cve_municipio)).sort((a,b)=>a-b),Array.from({length:125},(_,i)=>i+1));
 assert.equal(items.every(m=>m.cve_entidad===15&&m.municipio&&m.poligono.startsWith('MULTIPOLYGON')),true);
});

test('el formulario muestra los 125 municipios aun antes de completar la validación del código',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 const select=html.match(/<select id="confirmMunicipio"[^>]*>([\s\S]*?)<\/select>/)?.[1];
 assert.ok(select,'Falta el select de municipio');
 const options=[...select.matchAll(/<option value="(\d+)"/g)].map(x=>Number(x[1]));
 assert.equal(options.length,125);
 assert.deepEqual(options.sort((a,b)=>a-b),Array.from({length:125},(_,i)=>i+1));
});

test('API de municipios entrega ID y nombre sin exponer polígonos',async()=>{
 const original=pool.query;
 pool.query=async(sql)=>{assert.match(sql,/SELECT id,nombre FROM municipios_edomex/);return {rows:[{id:106,nombre:'Toluca'}]};};
 try{
  const layer=router.stack.find(x=>x.route?.path==='/municipios');
  const handle=layer.route.stack[0].handle;
  let output;
  await handle({}, {json(data){output=data;}}, e=>{throw e;});
  assert.deepEqual(output,[{id:106,nombre:'Toluca'}]);
 }finally{pool.query=original;}
});
