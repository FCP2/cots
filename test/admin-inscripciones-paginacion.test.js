'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pool}=require('../config/database');
const router=require('../routes/admin');
const handler=router.stack.find(x=>x.route?.path==='/inscripciones'&&x.route.methods.get).route.stack[0].handle;

async function consultar(query){
 let body,code=200,error;
 const res={set(){return this;},status(value){code=value;return this;},json(value){body=value;return this;}};
 await handler({query},res,e=>{error=e;});
 assert.ifError(error);
 return {body,code};
}

test('inscripciones entrega páginas de 20, ordena en SQL y conserva el filtro',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{
  calls.push({sql,params});
  return sql.startsWith('SELECT count(*)::int AS total')?{rows:[{total:45}]}:{rows:[{id:21,documentos_count:2}]};
 };
 try{
  const {body,code}=await consultar({invitacion_id:'9',pagina:'2',orden:'nombre',direccion:'asc'});
  assert.equal(code,200);
  assert.deepEqual(body,{registros:[{id:21,documentos_count:2}],total:45,pagina:2,paginas:3});
  assert.match(calls[1].sql,/FROM documentos_inscripcion doc WHERE doc.inscripcion_id=s.id/);
  assert.match(calls[1].sql,/docs.documentos_count/);
  assert.match(calls[1].sql,/LEFT JOIN LATERAL/);
  assert.match(calls[1].sql,/ultima\.admin_nombre AS ultimo_admin_nombre/);
  assert.deepEqual(calls[0].params,['9']);
  assert.deepEqual(calls[1].params,['9',20]);
  assert.match(calls[1].sql,/ORDER BY concat_ws\(' ',s.nombre,s.apellido_paterno,s.apellido_materno\) ASC NULLS LAST,s.id DESC/);
  assert.match(calls[1].sql,/LIMIT 20 OFFSET \$2/);
 }finally{pool.query=original;}
});

test('filtra fechas locales y cantidad de PDF antes de paginar; ordena el total de documentos en SQL',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{
  calls.push({sql,params});
  return sql.startsWith('SELECT count(*)::int AS total')?{rows:[{total:41}]}:{rows:[{id:8,documentos_count:7}]};
 };
 try{
  const {body,code}=await consultar({fecha_desde:'2026-12-01',fecha_hasta:'2026-12-07',documentos:'7',orden:'documentos_count',direccion:'desc',pagina:'2'});
  assert.equal(code,200);assert.equal(body.pagina,2);
  assert.deepEqual(calls[0].params,[null,'2026-12-01','2026-12-07',7]);
  assert.deepEqual(calls[1].params,[null,20,'2026-12-01','2026-12-07',7]);
  for(const call of calls){
   assert.match(call.sql,/s\.creado_en >= \(\$\d+::date::timestamp AT TIME ZONE 'America\/Mexico_City'\)/);
   assert.match(call.sql,/s\.creado_en < \(\(\$\d+::date \+ 1\)::timestamp AT TIME ZONE 'America\/Mexico_City'\)/);
   assert.match(call.sql,/docs\.documentos_count=\$\d+/);
  }
  assert.match(calls[1].sql,/ORDER BY docs\.documentos_count DESC NULLS LAST,s.id DESC/);
  assert.match(calls[1].sql,/LIMIT 20 OFFSET \$2/);
  assert.equal((await consultar({fecha_desde:'2026-12-08',fecha_hasta:'2026-12-07'})).code,400);
  assert.equal((await consultar({fecha_desde:'2026-02-30'})).code,400);
  assert.equal((await consultar({documentos:'8'})).code,400);
  assert.equal((await consultar({documentos:['1','2']})).code,400);
 }finally{pool.query=original;}
});

test('filtra documentos faltantes o adjuntos en todas las páginas sin alterar el conteo de PDF',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{
  calls.push({sql,params});
  return sql.startsWith('SELECT count(*)::int AS total')?{rows:[{total:23}]}:{rows:[{id:14,documentos_count:6}]};
 };
 try{
  const {body}=await consultar({documentos:'6',tipo_documento:'constancia_fiscal',estado_documento:'faltante',pagina:'2'});
  assert.equal(body.total,23);assert.equal(body.pagina,2);
  assert.deepEqual(calls[0].params,[null,6,'constancia_fiscal']);
  assert.deepEqual(calls[1].params,[null,20,6,'constancia_fiscal']);
  for(const call of calls){
   assert.match(call.sql,/docs\.documentos_count=\$\d+/);
   assert.match(call.sql,/NOT EXISTS \(SELECT 1 FROM documentos_inscripcion filtro_doc WHERE filtro_doc\.inscripcion_id=s\.id AND filtro_doc\.tipo=\$\d+\)/);
  }
  calls.length=0;
  await consultar({tipo_documento:'ine_frente',estado_documento:'adjunto'});
  assert.match(calls[0].sql,/AND EXISTS \(SELECT 1 FROM documentos_inscripcion filtro_doc/);
  assert.equal((await consultar({tipo_documento:'constancia_fiscal'})).code,400);
  assert.equal((await consultar({estado_documento:'faltante'})).code,400);
  assert.equal((await consultar({tipo_documento:'otro',estado_documento:'faltante'})).code,400);
 }finally{pool.query=original;}
});

test('inscripciones limita la página solicitada y rechaza orden no permitido',async()=>{
 const original=pool.query;
 pool.query=async sql=>sql.startsWith('SELECT count(*)::int AS total')?{rows:[{total:21}]}:{rows:[]};
 try{
  const {body}=await consultar({pagina:'999'});
  assert.equal(body.pagina,2);
  assert.equal((await consultar({orden:'s.id; DROP TABLE inscripciones'})).code,400);
  assert.equal((await consultar({pagina:'0'})).code,400);
 }finally{pool.query=original;}
});

test('buscador filtra nombre sin acentos, CURP y sección sin cargar todas las filas',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{
  calls.push({sql,params});
  return sql.startsWith('SELECT count(*)::int AS total')?{rows:[{total:2}]}:{rows:[{id:51,revisado:false}]};
 };
 try{
  const {body,code}=await consultar({buscar:'  JOSÉ   Pérez  ',pagina:'1'});
  assert.equal(code,200);assert.equal(body.total,2);
  assert.deepEqual(calls[0].params,[null,['jose','perez']]);
  assert.deepEqual(calls[1].params,[null,0,['jose','perez']]);
  assert.match(calls[0].sql,/JOIN invitaciones i/);
  assert.match(calls[0].sql,/translate\(lower\(concat_ws/);
  assert.match(calls[1].sql,/LIMIT 20 OFFSET \$2/);
  assert.equal((await consultar({buscar:'x'.repeat(101)})).code,400);
  assert.equal((await consultar({buscar:['a','b']})).code,400);
 }finally{pool.query=original;}
});
