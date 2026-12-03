'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const test=require('node:test');
const assert=require('node:assert/strict');
const {pool}=require('../config/database');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const admin=require('../routes/admin');
const confirmacion=require('../routes/confirmacion');
const adminHandler=(method,path)=>admin.stack.find(x=>x.route?.path===path&&x.route.methods[method]).route.stack.at(-1).handle;
const confirmHandler=(method,path)=>confirmacion.stack.find(x=>x.route?.path===path&&x.route.methods[method]).route.stack.at(-1).handle;
function response(){const state={status:200,body:null};return {state,res:{status(n){state.status=n;return this;},set(){return this;},json(v){state.body=v;return this;}}};}

test('administración aprueba y reabre solo la inscripción elegida con auditoría',async()=>{
 const original=pool.connect,queries=[];let revisado=false;
 pool.connect=async()=>({query:async(sql,params)=>{
  queries.push({sql,params});
  if(sql.startsWith('SELECT id,revisado,version_captura'))return {rows:[{id:51,revisado,version_captura:'v2'}]};
  if(sql.includes('SELECT EXISTS(SELECT 1 FROM documentos_inscripcion'))return {rows:[{disponibles:true}]};
  if(sql.startsWith('UPDATE inscripciones SET revisado=')){revisado=params[1];return {rows:[{revisado,revisado_en:revisado?'2026-12-03T12:00:00Z':null}]};}
  return {rows:[]};
 },release(){}});
 try{
  for(const value of [true,false]){
   const {state,res}=response();let error;
   await adminHandler('patch','/inscripciones/:id/revision')({params:{id:'51'},body:{revisado:value},usuario:{id:7}},res,e=>{error=e;});
   assert.ifError(error);assert.equal(state.status,200);assert.equal(state.body.revisado,value);
  }
  const cambios=queries.filter(q=>q.sql.startsWith('UPDATE inscripciones SET revisado='));
  assert.deepEqual(cambios.map(q=>q.params.slice(0,2)),[['51',true],['51',false]]);
  assert.match(cambios[0].sql,/revisado=\$2::boolean/);
  assert.match(cambios[0].sql,/revisado_por=CASE WHEN \$2::boolean THEN \$3::bigint/);
  assert.equal(queries.filter(q=>q.sql.includes('INSERT INTO auditoria')).length,2);
 }finally{pool.connect=original;}
});

test('una sesión abierta no puede modificar la ficha después de la aprobación',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  return sql.includes('SELECT revisado FROM inscripciones')?{rows:[{revisado:true}]}:{rows:[]};
 },release(){}});
 try{
  const {state,res}=response();let error;
  await confirmHandler('put','/ficha')({inscripcionId:51,body:{nivel_estudios:'licenciatura',otro_nivel:'',estatus_estudios:'titulado',cursos:'',sin_experiencia_laboral:true,experiencias:[]}},res,e=>{error=e;});
  assert.ifError(error);assert.equal(state.status,409);assert.match(state.body.error,/revisado y cerrado/);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO fichas_curriculares')),false);
 }finally{pool.connect=original;}
});

test('un registro aprobado rechaza PDF nuevos y limpia el archivo temporal',async()=>{
 const original=pool.connect,previous=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-revision-'));
 process.env.PHOTO_STORAGE_DIR=dir;
 pool.connect=async()=>({query:async sql=>sql.includes('SELECT revisado FROM inscripciones')?{rows:[{revisado:true}]}:{rows:[]},release(){}});
 try{
  const {state,res}=response();let error;
  await confirmHandler('put','/documentos/:tipo')({params:{tipo:'ine_frente'},inscripcionId:51,
   body:Buffer.from(`%PDF-1.4\n${' '.repeat(110)}\n%%EOF`),get:()=> 'application/pdf'},res,e=>{error=e;});
  assert.ifError(error);assert.equal(state.status,409);
  assert.deepEqual(await fs.readdir(path.join(dir,'documentos')),[]);
 }finally{
  pool.connect=original;
  if(previous===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=previous;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('el corte final consulta fecha de aprobación y exige revisión vigente',async()=>{
 const original=pool.query,queries=[];
 pool.query=async(sql,params)=>{queries.push({sql,params});return {rows:[]};};
 try{
  const {state,res}=response();let error;
  await adminHandler('get','/reportes/fichas/previa')({query:{documentadas:'true',revisadas:'true',desde:'2026-12-03T00:00:00.000Z',hasta:'2026-12-04T00:00:00.000Z'}},res,e=>{error=e;});
  assert.ifError(error);assert.equal(state.body.fichas,0);
  const sql=queries.find(q=>q.sql.includes('FROM inscripciones s')).sql;
  assert.match(sql,/s\.revisado=true AND s\.revisado_en >= \$1::timestamptz/);
  assert.doesNotMatch(sql,/HAVING max\(actualizado_en\)/);
  assert.ok(queries.some(q=>q.params?.[0]==='REPORTE_FICHAS_REVISADAS_CORTE'));
 }finally{pool.query=original;}
});
