'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pool}=require('../config/database');
const router=require('../routes/admin');
const {auth,admin}=require('../middleware/auth');
const handler=(route)=>router.stack.find(x=>x.route?.path===route&&x.route.methods.get).route.stack[0].handle;
const deleteHandler=(route)=>router.stack.find(x=>x.route?.path===route&&x.route.methods.delete).route.stack[0].handle;
const putHandler=(route)=>router.stack.find(x=>x.route?.path===route&&x.route.methods.put).route.stack.at(-1).handle;
function response(){const state={status:200,body:null,archivo:null,headers:null};return {state,res:{status(n){state.status=n;return this;},set(h,v){state.headers={...state.headers,...(typeof h==='string'?{[h]:v}:h)};return this;},getHeader(n){return state.headers?.[n];},json(v){state.body=v;return this;},sendStatus(n){state.status=n;return this;},type(){return this;},sendFile(p){state.archivo=p;return this;}}};}

test('ambas rutas de documentos permanecen detrás de autenticación administrativa',()=>{
 assert.deepEqual(router.stack.filter(layer=>!layer.route).map(layer=>layer.handle),[auth,admin]);
});

test('la lista de adjuntos consulta solo una inscripción activa',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});
  return sql.includes('SELECT id FROM inscripciones')?{rows:[{id:42}]}:
   sql.includes('FROM auditoria')?{rows:[{tipo:'ine_reverso'}]}:
   {rows:[{tipo:'ine_frente',bytes:120000,actualizado_en:'2026-12-01'}]};
 };
 try{
  const out=response();let error;
  await handler('/inscripciones/:id/documentos')({params:{id:'42'}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.documentos[0].tipo,'ine_frente');
  assert.equal(calls.length,3);assert.equal(calls.every(c=>c.params[0]==='42'),true);
  assert.match(calls[1].sql,/FROM documentos_inscripcion/);
  assert.deepEqual(out.state.body.revocados,['ine_reverso']);
  assert.equal(out.state.headers['Cache-Control'],'private, no-store');
  calls.length=0;
  const invalid=response();await handler('/inscripciones/:id/documentos')({params:{id:'../42'}},invalid.res,e=>{error=e;});
  assert.ifError(error);assert.equal(invalid.state.status,400);assert.equal(calls.length,0);
  pool.query=async()=>({rows:[]});
  const missing=response();await handler('/inscripciones/:id/documentos')({params:{id:'42'}},missing.res,e=>{error=e;});
  assert.ifError(error);assert.equal(missing.state.status,404);
 }finally{pool.query=original;}
});

test('PDF administrativo valida tipo, ID y nombre de archivo antes de servirlo',async()=>{
 const original=pool.query,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-admin-documentos-'));
 const archivo='123e4567-e89b-12d3-a456-426614174000.pdf';
 await fs.mkdir(path.join(dir,'documentos'));
 await fs.writeFile(path.join(dir,'documentos',archivo),'%PDF-1.4\n%%EOF');
 process.env.PHOTO_STORAGE_DIR=dir;
 pool.query=async(sql,params)=>({rows:[{archivo}]});
 try{
  const route=handler('/inscripciones/:id/documentos/:tipo'),out=response();let error;
  out.res.set('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'");
  await route({params:{id:'42',tipo:'ine_frente'}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.archivo,path.join(dir,'documentos',archivo));
  assert.equal(out.state.headers['Content-Disposition'],'inline; filename="documento.pdf"');
  assert.match(out.state.headers['Content-Security-Policy'],/object-src 'none'; frame-ancestors 'self'/);
  pool.query=async()=>{throw Error('No debería consultar SQL');};
  const invalid=response();await route({params:{id:'42',tipo:'../../ine_frente'}},invalid.res,e=>{error=e;});
  assert.ifError(error);assert.equal(invalid.state.status,400);
  const badId=response();await route({params:{id:'-1',tipo:'ine_frente'}},badId.res,e=>{error=e;});
  assert.ifError(error);assert.equal(badId.state.status,400);
 }finally{
  pool.query=original;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('revocar un PDF borra solo su referencia y archivo; si estaba revisado reabre el registro',async()=>{
 const original=pool.query,oldConnect=pool.connect,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-revocar-documento-'));
 const archivo='123e4567-e89b-12d3-a456-426614174000.pdf',carpeta=path.join(dir,'documentos');
 await fs.mkdir(carpeta);await fs.writeFile(path.join(carpeta,archivo),'PDF previo');
 process.env.PHOTO_STORAGE_DIR=dir;
 const calls=[];
 pool.connect=async()=>({query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('SELECT id,revisado FROM inscripciones'))return {rows:[{id:42,revisado:true}]};
  if(sql.includes('DELETE FROM documentos_inscripcion'))return {rows:[{archivo}]};
  if(sql==='COMMIT')assert.equal((await fs.stat(path.join(carpeta,archivo))).isFile(),true);
  return {rows:[]};
 },release(){}});
 pool.query=async()=>({rows:[]});
 try{
  const out=response();let error;
  await deleteHandler('/inscripciones/:id/documentos/:tipo')({params:{id:'42',tipo:'ine_frente'},body:{observacion:'La imagen frontal está borrosa.'},usuario:{id:7}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);assert.equal(out.state.body.reabierto,true);
  assert.equal(out.state.body.archivo_eliminado,true);
  assert.deepEqual(calls.find(x=>x.sql.includes('DELETE FROM documentos_inscripcion')).params,['42','ine_frente']);
  assert.equal(calls.some(x=>x.sql.includes('SET revisado=false')),true);
  assert.equal(calls.some(x=>x.sql.includes('REVOCAR_DOCUMENTO')||x.params?.includes('REVOCAR_DOCUMENTO')),true);
  const auditoria=calls.find(x=>x.params?.includes('REVOCAR_DOCUMENTO'));
  assert.equal(JSON.parse(auditoria.params[4]).observacion,'La imagen frontal está borrosa.');
  await assert.rejects(fs.stat(path.join(carpeta,archivo)),{code:'ENOENT'});
 }finally{
  pool.query=original;pool.connect=oldConnect;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('revocar sin observación rechaza la solicitud antes de modificar el registro',async()=>{
 const original=pool.connect;let conexiones=0;
 pool.connect=async()=>{conexiones++;throw Error('No debería consultar la base');};
 try{
  const route=deleteHandler('/inscripciones/:id/documentos/:tipo');
  for(const body of [{},{observacion:'   '},{observacion:'mal'},
   {observacion:'Motivo válido',campo_extra:'no permitido'}]){
   const out=response();let error;
   await route({params:{id:'42',tipo:'ine_frente'},body,usuario:{id:7}},out.res,e=>{error=e;});
   assert.ifError(error);assert.equal(out.state.status,400);
  }
  assert.equal(conexiones,0);
 }finally{pool.connect=original;}
});

test('revoca varios PDF en una transacción y conserva la observación por documento',async()=>{
 const original=pool.query,oldConnect=pool.connect,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-revocacion-lote-')),carpeta=path.join(dir,'documentos');
 const archivos=['123e4567-e89b-12d3-a456-426614174001.pdf','123e4567-e89b-12d3-a456-426614174002.pdf'];
 await fs.mkdir(carpeta);for(const archivo of archivos)await fs.writeFile(path.join(carpeta,archivo),'PDF previo');
 process.env.PHOTO_STORAGE_DIR=dir;
 const calls=[];
 pool.connect=async()=>({query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('SELECT id,revisado FROM inscripciones'))return {rows:[{id:42,revisado:true}]};
  if(sql.includes('DELETE FROM documentos_inscripcion'))return {rows:[{tipo:'ine_frente',archivo:archivos[0]},{tipo:'ine_reverso',archivo:archivos[1]}]};
  if(sql==='COMMIT')for(const archivo of archivos)assert.equal((await fs.stat(path.join(carpeta,archivo))).isFile(),true);
  return {rows:[]};
 },release(){}});
 pool.query=async()=>({rows:[]});
 try{
  const out=response();let error;
  await deleteHandler('/inscripciones/:id/documentos')({params:{id:'42'},body:{tipos:['ine_frente','ine_reverso'],observacion:'Ambos PDF son ilegibles.'},usuario:{id:7}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);assert.equal(out.state.body.reabierto,true);
  assert.equal(out.state.body.archivos_eliminados,2);
  assert.equal(calls.filter(x=>x.sql==='COMMIT').length,1);
  assert.equal(calls.filter(x=>x.sql.includes('SET revisado=false')).length,1);
  const auditorias=calls.filter(x=>x.params?.includes('REVOCAR_DOCUMENTO'));
  assert.equal(auditorias.length,2);
  assert.deepEqual(auditorias.map(x=>JSON.parse(x.params[4]).observacion),['Ambos PDF son ilegibles.','Ambos PDF son ilegibles.']);
  for(const archivo of archivos)await assert.rejects(fs.stat(path.join(carpeta,archivo)),{code:'ENOENT'});
 }finally{
  pool.query=original;pool.connect=oldConnect;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('rechaza un lote desactualizado o duplicado sin confirmar revocaciones parciales',async()=>{
 const original=pool.connect,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-revocacion-invalida-'));
 process.env.PHOTO_STORAGE_DIR=dir;
 const calls=[];
 pool.connect=async()=>({query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('SELECT id,revisado FROM inscripciones'))return {rows:[{id:42,revisado:false}]};
  if(sql.includes('DELETE FROM documentos_inscripcion'))return {rows:[{tipo:'ine_frente',archivo:'123e4567-e89b-12d3-a456-426614174001.pdf'}]};
  return {rows:[]};
 },release(){}});
 try{
  const route=deleteHandler('/inscripciones/:id/documentos');let error;
  const repetido=response();
  await route({params:{id:'42'},body:{tipos:['ine_frente','ine_frente'],observacion:'PDF ilegible'},usuario:{id:7}},repetido.res,e=>{error=e;});
  assert.ifError(error);assert.equal(repetido.state.status,400);assert.equal(calls.length,0);
  const desactualizado=response();
  await route({params:{id:'42'},body:{tipos:['ine_frente','ine_reverso'],observacion:'PDF ilegible'},usuario:{id:7}},desactualizado.res,e=>{error=e;});
  assert.ifError(error);assert.equal(desactualizado.state.status,409);
  assert.equal(calls.some(x=>x.sql==='ROLLBACK'),true);
  assert.equal(calls.some(x=>x.sql==='COMMIT'||x.params?.includes('REVOCAR_DOCUMENTO')),false);
 }finally{
  pool.connect=original;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('administración reemplaza un solo PDF, reabre el registro y borra el anterior tras confirmar',async()=>{
 const original=pool.query,oldConnect=pool.connect,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-reemplazar-documento-'));
 const viejo='123e4567-e89b-12d3-a456-426614174000.pdf',carpeta=path.join(dir,'documentos');
 const pdf=Buffer.from('%PDF-1.4\n'+('contenido de prueba\n'.repeat(10))+'%%EOF');
 await fs.mkdir(carpeta);await fs.writeFile(path.join(carpeta,viejo),'PDF previo');
 process.env.PHOTO_STORAGE_DIR=dir;
 const calls=[];
 pool.connect=async()=>({query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('SELECT id,revisado FROM inscripciones'))return {rows:[{id:42,revisado:true}]};
  if(sql.includes('SELECT archivo FROM documentos_inscripcion'))return {rows:[{archivo:viejo}]};
  if(sql==='COMMIT')assert.equal((await fs.stat(path.join(carpeta,viejo))).isFile(),true);
  return {rows:[]};
 },release(){}});
 pool.query=async()=>({rows:[]});
 try{
  const out=response();let error;
  await putHandler('/inscripciones/:id/documentos/:tipo')({params:{id:'42',tipo:'ine_frente'},body:pdf,
   usuario:{id:7},get:()=> 'application/pdf'},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);assert.equal(out.state.body.reabierto,true);
  assert.equal(out.state.body.archivo_anterior_eliminado,true);
  const cambio=calls.find(x=>x.sql.startsWith('INSERT INTO documentos_inscripcion'));
  assert.deepEqual(cambio.params.slice(0,2),['42','ine_frente']);
  assert.deepEqual(await fs.readFile(path.join(carpeta,cambio.params[2])),pdf);
  await assert.rejects(fs.stat(path.join(carpeta,viejo)),{code:'ENOENT'});
  assert.equal(calls.some(x=>x.sql.includes('SET revisado=false')),true);
  assert.equal(calls.some(x=>x.params?.includes('REEMPLAZAR_DOCUMENTO')),true);
 }finally{
  pool.query=original;pool.connect=oldConnect;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('administración puede reponer un PDF revocado aunque ya no exista su fila',async()=>{
 const original=pool.connect,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-reponer-documento-'));
 process.env.PHOTO_STORAGE_DIR=dir;
 const pdf=Buffer.from('%PDF-1.4\n'+('reposición\n'.repeat(20))+'%%EOF'),calls=[];
 pool.connect=async()=>({query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('SELECT id,revisado FROM inscripciones'))return {rows:[{id:42,revisado:false}]};
  if(sql.includes('SELECT archivo FROM documentos_inscripcion'))return {rows:[]};
  return {rows:[]};
 },release(){}});
 try{
  const out=response();let error;
  await putHandler('/inscripciones/:id/documentos/:tipo')({params:{id:'42',tipo:'ine_frente'},body:pdf,
   usuario:{id:7},get:()=> 'application/pdf'},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);assert.equal(out.state.body.agregado,true);
  assert.equal(out.state.body.archivo_anterior_eliminado,null);
  const alta=calls.find(x=>x.sql.startsWith('INSERT INTO documentos_inscripcion'));
  assert.deepEqual(alta.params.slice(0,2),['42','ine_frente']);
  assert.deepEqual(await fs.readFile(path.join(dir,'documentos',alta.params[2])),pdf);
  assert.equal(calls.some(x=>x.params?.includes('AGREGAR_DOCUMENTO')),true);
 }finally{
  pool.connect=original;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('un PDF inválido o una falla SQL conserva el archivo vigente',async()=>{
 const original=pool.connect,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-fallo-reemplazo-'));
 const viejo='123e4567-e89b-12d3-a456-426614174000.pdf',carpeta=path.join(dir,'documentos');
 await fs.mkdir(carpeta);await fs.writeFile(path.join(carpeta,viejo),'PDF vigente');
 process.env.PHOTO_STORAGE_DIR=dir;
 const route=putHandler('/inscripciones/:id/documentos/:tipo');
 try{
  const invalid=response();let error;
  await route({params:{id:'42',tipo:'ine_frente'},body:Buffer.from('no es PDF'),get:()=> 'application/pdf'},invalid.res,e=>{error=e;});
  assert.ifError(error);assert.equal(invalid.state.status,400);
  pool.connect=async()=>({query:async sql=>{
   if(sql.includes('SELECT id,revisado FROM inscripciones'))return {rows:[{id:42,revisado:false}]};
   if(sql.includes('SELECT archivo FROM documentos_inscripcion'))return {rows:[{archivo:viejo}]};
   if(sql.startsWith('INSERT INTO documentos_inscripcion'))throw Error('Falla SQL simulada');
   return {rows:[]};
  },release(){}});
  const pdf=Buffer.from('%PDF-1.4\n'+('datos\n'.repeat(30))+'%%EOF');
  const out=response();error=null;
  await route({params:{id:'42',tipo:'ine_frente'},body:pdf,usuario:{id:7},get:()=> 'application/pdf'},out.res,e=>{error=e;});
  assert.match(error.message,/Falla SQL simulada/);
  assert.deepEqual(await fs.readdir(carpeta),[viejo]);
 }finally{
  pool.connect=original;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('un PDF con acciones activas se rechaza sin reemplazar el vigente',async()=>{
 const original=pool.connect,oldDir=process.env.PHOTO_STORAGE_DIR;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-pdf-activo-'));
 const vigente='123e4567-e89b-12d3-a456-426614174000.pdf',carpeta=path.join(dir,'documentos');
 await fs.mkdir(carpeta);await fs.writeFile(path.join(carpeta,vigente),'PDF vigente');
 process.env.PHOTO_STORAGE_DIR=dir;
 let conexiones=0;
 pool.connect=async()=>{conexiones++;throw Error('No se debe consultar la base');};
 try{
  const out=response();let error;
  const body=Buffer.from(`%PDF-1.7\n${' '.repeat(110)}\n/JavaScript\n%%EOF`);
  await putHandler('/inscripciones/:id/documentos/:tipo')({params:{id:'42',tipo:'ine_frente'},body,get:()=> 'application/pdf'},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,400);assert.equal(conexiones,0);
  assert.deepEqual(await fs.readdir(carpeta),[vigente]);
 }finally{
  pool.connect=original;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});
