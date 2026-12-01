'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
process.env.DATA_ENCRYPTION_KEY||=Buffer.alloc(32,0x5a).toString('hex');
const test=require('node:test');
const assert=require('node:assert/strict');
const ExcelJS=require('exceljs');
const {pool}=require('../config/database');
const {cifrarDatosBancarios}=require('../utils/datos-bancarios');
const router=require('../routes/admin');

test('el reporte final usa el layout y solo consulta registros con identificador',async()=>{
 const original=pool.query;
 const handler=router.stack.find(layer=>layer.route?.path==='/reportes/layout-cot-refuerzo.xlsx').route.stack[0].handle;
 const bancarios={banco:'Banco Uno',clabe_interbancaria:'012345678901234567',cuenta_bancaria:'0012345678',sucursal_bancaria:'Centro',titular:'Ana López'};
 pool.query=async sql=>{
  assert.match(sql,/s\.version_captura IS NOT NULL/);
  assert.match(sql,/s\.eliminado_en IS NULL/);
  assert.match(sql,/municipios_edomex m ON m\.id=s\.id_municipio/);
  return {rows:[{id:42,nombre:'Ana',apellido_paterno:'López',apellido_materno:'García',
   fecha_nacimiento:'1990-01-02',codigo_postal:'01234',curp:'ABCD900102MDFXYZ01',
   seccion_electoral:'0042',telefono:'5512345678',distrito_numero:7,municipio:'Toluca',
   rfc:'LOGA900102',homoclave:'ABC',datos_bancarios_cifrados:cifrarDatosBancarios(bancarios)}]};
 };
 let buffer,error,headers;
 try{await handler({},{status(n){this.code=n;return this;},json(v){this.body=v;},set(v){headers=v;return this;},send(v){buffer=v;}},e=>{error=e;});}
 finally{pool.query=original;}
 assert.ifError(error);assert.match(headers['Content-Disposition'],/reporte-final-layout-cot-refuerzo\.xlsx/);
 const book=new ExcelJS.Workbook();await book.xlsx.load(buffer);
 const sheet=book.getWorksheet('LayoutCotRefuerzo');
 assert.equal(sheet.columnCount,35);
 assert.equal(sheet.getCell('A1').value,'NUMERO CONSECUTIVO');
 assert.equal(sheet.getCell('AI1').value,'TITULAR* (NOMBRE COMPLETO DEL TITULAR)');
 assert.equal(sheet.getCell('B2').value,'López');
 assert.equal(sheet.getCell('M2').value,'Toluca');
 assert.equal(sheet.getCell('P2').value,'ABCD900102MDFXYZ01');
 assert.equal(sheet.getCell('T2').value,'LOGA900102ABC');
 assert.equal(sheet.getCell('U2').value,'0042');
 assert.equal(sheet.getCell('AC2').value,'Banco Uno');
 assert.equal(sheet.getCell('AD2').value,'012345678901234567');
 assert.equal(sheet.getCell('AE2').value,'0012345678');
 assert.equal(sheet.getCell('AH2').value,7);
 assert.equal(sheet.getCell('AI2').value,'Ana López');
});
