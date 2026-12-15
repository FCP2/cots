'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
const test=require('node:test');
const assert=require('node:assert/strict');
const ExcelJS=require('exceljs');
const {pool}=require('../config/database');
const router=require('../routes/admin');
const route=router.stack.find(x=>x.route?.path==='/reportes/documentacion.xlsx'&&x.route.methods.get).route.stack[0].handle;

test('control Excel incluye revocados sin aprobación previa y señala PDF pendientes',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});return {rows:[{
  id:'42',nombre_completo:'María Pérez López',invitador_nombre:'Responsable',distrito_numero:17,
  seccion_electoral:'0042',creado_en:'2026-12-03T10:00:00Z',revisado:false,
  documentos:['ine_frente','acta_nacimiento'],aprobado_alguna_vez:false,pdf_revocados:['ine_reverso'],
  observaciones:{ine_reverso:'La imagen del reverso está borrosa.'}
 },{
  id:'43',nombre_completo:'Juan Gómez Ruiz',invitador_nombre:'Responsable',distrito_numero:17,
  seccion_electoral:'0043',creado_en:'2026-12-03T11:00:00Z',revisado:false,
  documentos:['ine_frente'],aprobado_alguna_vez:false,pdf_intervenidos:['ine_frente']
 }]};};
 try{
  let data,headers,error;
  await route({}, {set(value){headers=value;return this;},send(value){data=value;return this;}},e=>{error=e;});
  assert.ifError(error);assert.equal(headers['Cache-Control'],'private, no-store');
  assert.match(calls[0].sql,/s\.eliminado_en IS NULL AND s\.version_captura IS NOT NULL/);
  assert.match(calls[0].sql,/accion='APROBAR_REVISION'/);
  assert.match(calls[0].sql,/s\.revisado=true OR COALESCE\(historial\.aprobado_alguna_vez,false\)/);
  assert.match(calls[0].sql,/historial\.pdf_revocados IS NOT NULL OR historial\.pdf_intervenidos IS NOT NULL/);
  assert.match(calls[0].sql,/DISTINCT ON \(entidad_id,detalle->>'tipo'\)/);
  const book=new ExcelJS.Workbook();await book.xlsx.load(data);
  const sheet=book.getWorksheet('Estado de documentos'),resumen=book.getWorksheet('Resumen');
  assert.equal(sheet.getCell('B2').value,'María Pérez López');
  assert.equal(sheet.getCell('I2').value,'✓');assert.equal(sheet.getCell('J2').value,'✕');
  assert.equal(sheet.getCell('K2').value,'✓');assert.equal(sheet.getCell('P2').value,5);
  assert.match(sheet.getCell('Q2').value,/INE trasera/);
  assert.equal(sheet.getCell('G2').value,'En revisión · PDF revocado');
  assert.equal(sheet.getCell('R2').value,'INE trasera');
  assert.match(sheet.getCell('T2').value,/INE trasera \(pendiente\): La imagen del reverso está borrosa\./);
  assert.equal(sheet.getCell('G3').value,'En revisión · PDF actualizado');
  assert.equal(sheet.getCell('S3').value,'INE frontal');
  assert.equal(resumen.getCell('B2').value,2);
  assert.equal(resumen.getCell('B7').value,2);
  assert.equal(resumen.getCell('B8').value,1);
  assert.equal(resumen.getCell('B9').value,1);
  assert.equal(JSON.stringify(book.model).includes('CURP completa'),false);
 }finally{pool.query=original;}
});

test('reporte desde la tabla incluye registros activos sin PDF y respeta los filtros visibles',async()=>{
 const original=pool.query,calls=[];
 pool.query=async(sql,params)=>{calls.push({sql,params});return {rows:[{
  id:'52',nombre_completo:'María Pérez López',invitador_nombre:'Responsable',distrito_numero:17,
  seccion_electoral:'0042',creado_en:'2026-12-04T10:00:00Z',revisado:false,documentos:[]
 }]};};
 try{
  let data,headers,error;
  await route({query:{vista:'tabla',documentos:'0',fecha_desde:'2026-12-03',fecha_hasta:'2026-12-07',buscar:'María',invitacion_id:'4',tipo_documento:'constancia_fiscal',estado_documento:'faltante'}},
   {set(value){headers=value;return this;},send(value){data=value;return this;}},e=>{error=e;});
  assert.ifError(error);
  assert.deepEqual(calls[0].params,['4','2026-12-03','2026-12-07',['maria'],'constancia_fiscal',0]);
  assert.match(calls[0].sql,/HAVING count\(doc\.tipo\)=\$6::int/);
  assert.match(calls[0].sql,/NOT EXISTS \(SELECT 1 FROM documentos_inscripcion filtro_doc WHERE filtro_doc\.inscripcion_id=s\.id AND filtro_doc\.tipo=\$5\)/);
  assert.match(calls[0].sql,/s\.eliminado_en IS NULL/);
  assert.doesNotMatch(calls[0].sql,/s\.version_captura IS NOT NULL/);
  assert.match(calls[0].sql,/AT TIME ZONE 'America\/Mexico_City'/);
  assert.match(headers['Content-Disposition'],/reporte-documentacion-0-pdf\.xlsx/);
  const book=new ExcelJS.Workbook();await book.xlsx.load(data);
  assert.equal(book.getWorksheet('Estado de documentos').getCell('H2').value,0);
  assert.equal(book.getWorksheet('Resumen').getCell('B2').value,1);
  assert.equal(book.getWorksheet('Resumen').getCell('B3').value,0);
  let status;
  await route({query:{vista:'tabla',documentos:'8'}},{status(value){status=value;return this;},json(){return this;}},e=>{error=e;});
  assert.equal(status,400);
  await route({query:{vista:'tabla',documentos:'0',tipo_documento:'otro',estado_documento:'faltante'}},{status(value){status=value;return this;},json(){return this;}},e=>{error=e;});
  assert.equal(status,400);
 }finally{pool.query=original;}
});
