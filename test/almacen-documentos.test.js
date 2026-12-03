'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {borrarAnterior,limpiarHuerfanos}=require('../services/almacen-documentos');

const nombres={
 vigente:'00000000-0000-4000-8000-000000000001.pdf',
 huerfano:'00000000-0000-4000-8000-000000000002.pdf',
 reciente:'00000000-0000-4000-8000-000000000003.pdf'
};

test('el reemplazo elimina el PDF antiguo solo después de perder su referencia',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-pdf-anterior-'));
 const archivo=path.join(dir,nombres.huerfano),pool={query:async()=>({rows:[{exists:1}]})};
 try{
  await fs.writeFile(archivo,'PDF anterior');
  assert.equal(await borrarAnterior(pool,dir,nombres.huerfano),false);
  assert.equal((await fs.stat(archivo)).isFile(),true);
  pool.query=async()=>({rows:[]});
  assert.equal(await borrarAnterior(pool,dir,nombres.huerfano),true);
  await assert.rejects(fs.stat(archivo),{code:'ENOENT'});
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('la limpieza conserva PDF referenciados y recientes; solo borra huérfanos antiguos',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-pdf-limpieza-'));
 const ahora=Date.now(),refs=new Set([nombres.vigente]);
 const pool={query:async(_sql,params)=>({rows:params?refs.has(params[0])?[{exists:1}]:[]:[{archivo:nombres.vigente}]})};
 try{
  for(const nombre of Object.values(nombres))await fs.writeFile(path.join(dir,nombre),'PDF de prueba');
  const viejo=new Date(ahora-3*60*60*1000);
  for(const nombre of [nombres.vigente,nombres.huerfano])await fs.utimes(path.join(dir,nombre),viejo,viejo);
  const previa=await limpiarHuerfanos(pool,{dir,ahora,aplicar:false});
  assert.equal(previa.elegibles,1);assert.equal(previa.eliminados,0);
  const resultado=await limpiarHuerfanos(pool,{dir,ahora});
  assert.equal(resultado.eliminados,1);
  await assert.rejects(fs.stat(path.join(dir,nombres.huerfano)),{code:'ENOENT'});
  assert.equal((await fs.stat(path.join(dir,nombres.vigente))).isFile(),true);
  assert.equal((await fs.stat(path.join(dir,nombres.reciente))).isFile(),true);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('si la base no responde, la limpieza no borra archivos',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-pdf-falla-'));
 const archivo=path.join(dir,nombres.huerfano),viejo=new Date(Date.now()-3*60*60*1000);
 try{
  await fs.writeFile(archivo,'PDF de prueba');await fs.utimes(archivo,viejo,viejo);
  await assert.rejects(limpiarHuerfanos({query:async()=>{throw Error('Sin base de datos');}},{dir}),/Sin base/);
  assert.equal((await fs.stat(archivo)).isFile(),true);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
