'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validarPDF}=require('../services/validar-pdf');

const pdf=(contenido='')=>Buffer.from(`%PDF-1.7\n${' '.repeat(110)}\n${contenido}\n%%EOF\n`);
const revisar=(contenido)=>validarPDF(pdf(contenido),'application/pdf');

test('acepta un PDF sencillo y no exige datos de un registro anterior',()=>{
 assert.equal(revisar('').ok,true);
 assert.equal(revisar('/AcroForm').ok,true);
});

test('rechaza contenido activo, adjuntos y cifrado antes de guardar',()=>{
 for(const nombre of ['/JavaScript','/J#61vaScript','/JS','/Launch','/EmbeddedFile','/RichMedia','/SubmitForm','/AA','/Encrypt']){
  assert.equal(revisar(nombre).ok,false,nombre);
 }
});

test('rechaza datos añadidos después del cierre y tipos incorrectos',()=>{
 assert.equal(validarPDF(Buffer.concat([pdf(),Buffer.from('ZIP')]),'application/pdf').ok,false);
 assert.equal(validarPDF(pdf(), 'application/octet-stream').ok,false);
 assert.equal(validarPDF(Buffer.from(' '.repeat(120)),'application/pdf').ok,false);
});
