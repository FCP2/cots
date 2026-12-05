'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {PassThrough}=require('node:stream');
const JSZip=require('jszip');
const ExcelJS=require('exceljs');
const {pool}=require('../config/database');
const router=require('../routes/admin');
const handler=(method,pathName)=>router.stack.find(x=>x.route?.path===pathName&&x.route.methods[method]).route.stack[0].handle;
const ficha={id:'51',nombre:'MARÍA',apellido_paterno:'PÉREZ',apellido_materno:'LÓPEZ',curp:'PELM900101MMCRRRA1',
 rfc:null,homoclave:null,telefono:'5512345678',distrito_numero:17,cabecera:'NEZAHUALCÓYOTL',seccion_electoral:'0042',
 creado_en:'2026-11-27T12:00:00Z',nivel_estudios:'LICENCIATURA',estatus_estudios:'TITULADO',cursos:'',
 sin_experiencia_laboral:true,foto_archivo:null,experiencias:[],documentos_count:1,documentos_actualizados_en:'2026-12-02T12:00:00Z'};
const filtro={documentadas:'true',desde:'2026-12-02T00:00:00.000Z',hasta:'2026-12-03T00:00:00.000Z'};

test('ZIP documentado incluye layout raíz, ficha y PDF en carpeta personal',async()=>{
 const previous=process.env.PHOTO_STORAGE_DIR,original=pool.query;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-reporte-documentos-'));
 const archivo='00000000-0000-4000-8000-000000000001.pdf';
 await fs.mkdir(path.join(dir,'documentos'));
 const pdf=Buffer.from('%PDF-1.4\n'+(' '.repeat(110))+'\n%%EOF');
 await fs.writeFile(path.join(dir,'documentos',archivo),pdf);
 process.env.PHOTO_STORAGE_DIR=dir;
 const queries=[];
 pool.query=async(sql,params)=>{
  queries.push({sql,params});
  if(sql.includes('SELECT inscripcion_id,tipo,archivo,bytes FROM documentos_inscripcion'))return {rows:[{inscripcion_id:'51',tipo:'ine_frente',archivo,bytes:pdf.length}]};
  if(sql.includes('LEFT JOIN datos_refuerzo_inscripcion a'))return {rows:[{...ficha,fecha_nacimiento:'1990-01-01'}]};
  return {rows:[ficha]};
 };
 let previa,error,headers;
 const res=new PassThrough(),chunks=[];res.set=value=>{headers=value;return res;};res.on('data',chunk=>chunks.push(chunk));
 try{
  await handler('get','/reportes/fichas/previa')({query:filtro},{set(){return this;},json(value){previa=value;}},e=>{error=e;});
  assert.ifError(error);assert.equal(previa.fichas,1);assert.equal(previa.documentos,1);
  const consulta=queries.find(q=>q.sql.includes('FROM inscripciones s'));
  assert.match(consulta.sql,/HAVING max\(actualizado_en\) >= \$1::timestamptz AND max\(actualizado_en\) < \$2::timestamptz/);
  assert.match(consulta.sql,/s\.eliminado_en IS NULL/);
  assert.doesNotMatch(consulta.sql,/s\.creado_en >=/);
  assert.deepEqual(consulta.params,[filtro.desde,filtro.hasta,null,null]);
  await handler('post','/reportes/fichas/descargar')({body:{...filtro,firma:previa.firma,decisiones:{}}},res,e=>{error=e;});
  assert.ifError(error);assert.equal(headers['Content-Type'],'application/zip');
  const zip=Buffer.concat(chunks);
  assert.equal(zip.subarray(0,2).toString(),'PK');
  assert.ok(zip.includes(Buffer.from('LayoutCotRefuerzo.xlsx')));
  assert.ok(zip.includes(Buffer.from('Distrito_17_NEZAHUALCÓYOTL/Seccion_0042/María Pérez López - 51/Ficha curricular - María Pérez López.pdf')));
  assert.ok(zip.includes(Buffer.from('María Pérez López - 51/Documentos/INE frontal.pdf')));
  const contenido=await JSZip.loadAsync(zip);
  const excel=new ExcelJS.Workbook();await excel.xlsx.load(await contenido.file('LayoutCotRefuerzo.xlsx').async('nodebuffer'));
  assert.equal(excel.getWorksheet('LayoutCotRefuerzo').getCell('B2').value,'Pérez');
  assert.equal(excel.getWorksheet('LayoutCotRefuerzo').getCell('D2').value,'María');
  assert.equal(excel.getWorksheet('LayoutCotRefuerzo').rowCount,2);
  assert.deepEqual(await contenido.file('Distrito_17_NEZAHUALCÓYOTL/Seccion_0042/María Pérez López - 51/Documentos/INE frontal.pdf').async('nodebuffer'),pdf);
  const corte=queries.find(q=>q.sql.includes('INSERT INTO auditoria'));
  assert.deepEqual(corte.params.slice(1,3),[filtro.desde,filtro.hasta]);
 }finally{
  pool.query=original;
  if(previous===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=previous;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('si falta un PDF del disco, no entrega un ZIP incompleto',async()=>{
 const previous=process.env.PHOTO_STORAGE_DIR,original=pool.query;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-reporte-faltante-'));
 process.env.PHOTO_STORAGE_DIR=dir;
 pool.query=async sql=>sql.includes('SELECT inscripcion_id,tipo,archivo,bytes FROM documentos_inscripcion')
  ?{rows:[{inscripcion_id:'51',tipo:'ine_frente',archivo:'00000000-0000-4000-8000-000000000001.pdf',bytes:150}]}
  :{rows:[ficha]};
 let previa,error,status=200,body;
 try{
  await handler('get','/reportes/fichas/previa')({query:filtro},{set(){return this;},json(value){previa=value;}},e=>{error=e;});
  assert.ifError(error);
  await handler('post','/reportes/fichas/descargar')({body:{...filtro,firma:previa.firma,decisiones:{}}},
   {status(value){status=value;return this;},json(value){body=value;}},e=>{error=e;});
  assert.ifError(error);assert.equal(status,409);assert.match(body.error,/Falta un documento/);
 }finally{
  pool.query=original;
  if(previous===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=previous;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('el siguiente corte comienza al terminar el último y rechaza rangos superpuestos',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});return {rows:[{detalle:{desde:'2026-12-01T00:00:00.000Z',hasta:'2026-12-02T12:00:00.000Z',registros:51,documentos:300}}]};};
 let status=200,body,error;
 try{
  await handler('get','/reportes/fichas/previa')({query:{...filtro,desde:'2026-12-02T11:59:59.000Z'}},
   {status(n){status=n;return this;},json(v){body=v;}},e=>{error=e;});
  assert.ifError(error);assert.equal(status,409);assert.match(body.error,/último corte/);
  assert.equal(calls.some(q=>q.sql.includes('FROM inscripciones s')),false);
  await handler('get','/reportes/fichas/ultimo-corte')({},
   {set(){return this;},json(v){body=v;}},e=>{error=e;});
  assert.ifError(error);assert.equal(body.ultimo.detalle.registros,51);
 }finally{pool.query=original;}
});

test('reiniciar solo entrega final conserva el corte anterior en auditoría y habilita fechas previas',async()=>{
 const original=pool.query,calls=[];
 const anterior={detalle:{desde:'2026-12-03T17:52:00.000Z',hasta:'2026-12-04T17:52:00.000Z',registros:15,documentos:105},creado_en:'2026-12-04T18:00:00.000Z'};
 let reiniciado=false,body,error;
 pool.query=async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes('INSERT INTO auditoria')){reiniciado=true;return {rows:[]};}
  if(sql.includes('SELECT detalle,creado_en FROM auditoria'))
   return {rows:reiniciado?[{detalle:{reinicio:true},creado_en:'2026-12-05T00:00:00.000Z'}]:[anterior]};
  return {rows:[]};
 };
 const res={status(){return this;},set(){return this;},json(v){body=v;return this;}};
 try{
  await handler('post','/reportes/fichas/reiniciar-corte-final')({body:{},usuario:{id:7}},res,e=>{error=e;});
  assert.ifError(error);assert.equal(body.ok,true);
  const audit=calls.find(q=>q.sql.includes('INSERT INTO auditoria'));
  assert.equal(audit.params[0],7);
  assert.equal(audit.params[1],'REPORTE_FICHAS_REVISADAS_REINICIO');
  assert.deepEqual(JSON.parse(audit.params[4]).corte_anterior,anterior.detalle);
  assert.equal(calls.some(q=>/DELETE FROM|UPDATE inscripciones|UPDATE documentos/.test(q.sql)),false);
  await handler('get','/reportes/fichas/ultimo-corte')({query:{revisadas:'true'}},res,e=>{error=e;});
  assert.ifError(error);assert.equal(body.ultimo,null);
  await handler('get','/reportes/fichas/previa')({query:{...filtro,revisadas:'true',desde:'2026-12-03T00:00:00.000Z',hasta:'2026-12-03T12:00:00.000Z'}},res,e=>{error=e;});
  assert.ifError(error);assert.equal(body.fichas,0);
 }finally{pool.query=original;}
});
