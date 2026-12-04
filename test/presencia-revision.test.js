'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pool}=require('../config/database');
const router=require('../routes/admin');
const {auth,admin}=require('../middleware/auth');
const handler=(method)=>router.stack.find(layer=>layer.route?.path==='/revision-presencia'&&layer.route.methods[method]).route.stack[0].handle;
const pestana='123e4567-e89b-42d3-a456-426614174000';
function response(){const state={status:200,body:null};return {state,res:{set(){return this;},status(n){state.status=n;return this;},json(value){state.body=value;return this;}}};}

test('la presencia de revisión exige sesión de administrador y muestra solo marcadores vigentes',async()=>{
 assert.deepEqual(router.stack.filter(layer=>!layer.route).map(layer=>layer.handle),[auth,admin]);
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});return {rows:[{usuario_id:'7',inscripcion_id:'42',admin_nombre:'Ana López',registro_nombre:'María Pérez'}]};};
 try{
  const out=response();let error;
  await handler('get')({},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.personas.length,1);
  assert.match(calls[0].sql,/actualizado_en>now\(\)-interval '35 seconds'/);
  assert.match(calls[0].sql,/s\.eliminado_en IS NULL/);
 }finally{pool.query=original;}
});

test('cada pestaña marca una inscripción activa y solo su administrador puede retirarla',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});return {rows:[{inscripcion_id:'42'}]};};
 try{
  const put=response();let error;
  await handler('put')({usuario:{id:7},body:{pestana_id:pestana,inscripcion_id:42}},put.res,e=>{error=e;});
  assert.ifError(error);assert.equal(put.state.body.ok,true);
  assert.deepEqual(calls[0].params,[7,pestana,42]);
  assert.match(calls[0].sql,/ON CONFLICT\(usuario_id,pestana_id\)/);
  const del=response();await handler('delete')({usuario:{id:7},body:{pestana_id:pestana}},del.res,e=>{error=e;});
  assert.ifError(error);assert.equal(del.state.body.ok,true);
  assert.deepEqual(calls[1].params,[7,pestana]);
  const bad=response();await handler('put')({usuario:{id:7},body:{pestana_id:'invalida',inscripcion_id:42}},bad.res,e=>{error=e;});
  assert.ifError(error);assert.equal(bad.state.status,400);assert.equal(calls.length,2);
 }finally{pool.query=original;}
});
