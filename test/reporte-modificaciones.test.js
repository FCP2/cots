'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const test=require('node:test');
const assert=require('node:assert/strict');
const ExcelJS=require('exceljs');
const {pool}=require('../config/database');
const router=require('../routes/admin');
const route=router.stack.find(x=>x.route?.path==='/reportes/modificaciones.xlsx'&&x.route.methods.get).route.stack[0].handle;
const lista=router.stack.find(x=>x.route?.path==='/reportes/modificaciones'&&x.route.methods.get).route.stack[0].handle;

test('la tabla pagina 20 registros y resume el último cambio y los PDF del rango',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});return {rows:[{
  id:'42',nombre_completo:'María Pérez',invitador_nombre:'Responsable',distrito_numero:17,
  seccion_electoral:'0042',revisado:false,ultima_en:'2026-12-17T12:30:00Z',movimientos:3,
  tipos:['INSCRIPCION_COMPLETADA:','REEMPLAZAR_DOCUMENTO_PERSONA:acta_nacimiento'],
  ultima_accion:'REEMPLAZAR_DOCUMENTO_PERSONA',ultimo_tipo:'acta_nacimiento',
  ultimo_admin_nombre:null,pdf_actuales:6,total:25
 }]};};
 try{
  let data,headers,error;
  await lista({query:{desde:'2026-12-17T00:00:00-06:00',hasta:'2026-12-18T00:00:00-06:00',pagina:'2'}},
   {set(name,value){headers={[name]:value};return this;},json(value){data=value;return this;}},e=>{error=e;});
  assert.ifError(error);assert.equal(headers['Cache-Control'],'private, no-store');
  assert.deepEqual(calls[0].params,['2026-12-17T00:00:00-06:00','2026-12-18T00:00:00-06:00',20]);
  assert.match(calls[0].sql,/LIMIT 20 OFFSET \$3/);
  assert.match(calls[0].sql,/s\.eliminado_en IS NULL/);
  assert.equal(data.total,25);assert.equal(data.pagina,2);assert.equal(data.registros.length,1);
  assert.equal(data.registros[0].ultimo_documento,'Acta de nacimiento');
  assert.match(data.registros[0].ultimo_cambio,/PDF reemplazado/);
  assert.match(data.registros[0].cambios.join(' '),/Acta de nacimiento/);
 }finally{pool.query=original;}
});

test('el Excel agrupa movimientos por registro y conserva el detalle y actor',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});return {rows:[
  {inscripcion_id:'42',fecha:'2026-12-17T12:30:00Z',accion:'REEMPLAZAR_DOCUMENTO',tipo:'ine_frente',usuario_id:'3',movimiento_id:'9',
   nombre_completo:'María Pérez',registro_creado_en:'2026-12-01T10:00:00Z',distrito_numero:17,seccion_electoral:'0042',
   revisado:false,invitador_nombre:'Responsable',pdf_actuales:6,admin_nombre:'Ana López'},
  {inscripcion_id:'42',fecha:'2026-12-17T11:00:00Z',accion:'INSCRIPCION_COMPLETADA',tipo:null,usuario_id:null,movimiento_id:'8',
   nombre_completo:'María Pérez',registro_creado_en:'2026-12-01T10:00:00Z',distrito_numero:17,seccion_electoral:'0042',
   revisado:false,invitador_nombre:'Responsable',pdf_actuales:6,admin_nombre:''},
  {inscripcion_id:'43',fecha:'2026-12-17T10:00:00Z',accion:'PDF_HISTORICO',tipo:'curp_actualizada',usuario_id:null,movimiento_id:'0',
   nombre_completo:'Juan Ruiz',registro_creado_en:'2026-12-02T10:00:00Z',distrito_numero:18,seccion_electoral:'0012',
   revisado:true,invitador_nombre:'Responsable',pdf_actuales:7,admin_nombre:''}
 ]};};
 try{
  let data,headers,error;
  await route({query:{desde:'2026-12-17T00:00:00-06:00',hasta:'2026-12-18T00:00:00-06:00'}},
   {set(value){headers=value;return this;},send(value){data=value;return this;}},e=>{error=e;});
  assert.ifError(error);
  assert.equal(headers['Cache-Control'],'private, no-store');
  assert.match(calls[0].sql,/s\.eliminado_en IS NULL/);
  assert.match(calls[0].sql,/INSCRIPCION_COMPLETADA/);
  assert.match(calls[0].sql,/PDF_HISTORICO/);
  assert.deepEqual(calls[0].params,['2026-12-17T00:00:00-06:00','2026-12-18T00:00:00-06:00']);
  const book=new ExcelJS.Workbook();await book.xlsx.load(data);
  const resumen=book.getWorksheet('Registros modificados'),movimientos=book.getWorksheet('Movimientos');
  assert.equal(resumen.rowCount,3);
  assert.equal(resumen.getCell('A2').value,'42');
  assert.equal(resumen.getCell('H2').value,2);
  assert.match(resumen.getCell('I2').value,/PDF reemplazado/);
  assert.equal(movimientos.rowCount,4);
  assert.equal(movimientos.getCell('F2').value,'Ana López');
  assert.equal(movimientos.getCell('E2').value,'INE frontal');
  assert.equal(movimientos.getCell('F3').value,'Formulario público; identidad no verificada');
  assert.equal(movimientos.getCell('F4').value,'Origen no registrado');
 }finally{pool.query=original;}
});

test('rechaza rangos de modificaciones invertidos',async()=>{
 let status,error;
 await route({query:{desde:'2026-12-18T00:00:00Z',hasta:'2026-12-17T00:00:00Z'}},
  {status(value){status=value;return this;},json(){return this;}},e=>{error=e;});
 assert.ifError(error);assert.equal(status,400);
});
