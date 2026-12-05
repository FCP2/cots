'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pool}=require('../config/database');
const router=require('../routes/admin');

test('el resumen cuenta revisados entre todos los registros activos',async()=>{
 const original=pool.query,queries=[];
 pool.query=async sql=>{
  queries.push(sql);
  if(sql.includes('FILTER (WHERE revisado=true)'))return {rows:[{total:20,revisados:7}]};
  return {rows:[{total:2}]};
 };
 try{
  const route=router.stack.find(layer=>layer.route?.path==='/resumen').route.stack[0].handle;
  let body,error;
  await route({}, {json(value){body=value;}},err=>{error=err;});
  assert.ifError(error);
  assert.deepEqual(body,{registros:20,revisados:7,distritos:2,invitaciones:2});
  assert.equal(queries.length,3);
  assert.match(queries[0],/eliminado_en IS NULL/);
 }finally{pool.query=original;}
});
