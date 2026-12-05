'use strict';

// Revisión preventiva de PDF nuevos. No sustituye un antivirus ni interpreta
// objetos comprimidos; los documentos existentes no pasan por este filtro.
const LIMITE=10*1024*1024;
const NOMBRES_ACTIVOS=new Set([
 'JavaScript','JS','Launch','EmbeddedFile','EmbeddedFiles','RichMedia',
 'SubmitForm','ImportData','GoToR','AA'
]);

function nombrePDF(token){
 return token.replace(/#([0-9a-fA-F]{2})/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)));
}

function validarPDF(data,contentType){
 if(!Buffer.isBuffer(data)||data.length<100||data.length>LIMITE||
    contentType?.split(';')[0]?.trim().toLowerCase()!=='application/pdf'||
    !/^%PDF-(?:1\.[0-7]|2\.0)(?:\r?\n|\r)/.test(data.subarray(0,12).toString('latin1')))
  return {ok:false,error:'Selecciona un PDF válido de hasta 10 MB.'};

 const contenido=data.toString('latin1');
 // Un cierre seguido de datos arbitrarios puede ocultar otro tipo de archivo.
 if(!/%%EOF[\x00\x09\x0A\x0C\x0D\x20]*$/.test(contenido))
  return {ok:false,error:'El PDF contiene datos después de su cierre. Genera nuevamente el archivo.'};

 for(const coincidencia of contenido.matchAll(/\/((?:[A-Za-z0-9_-]|#[0-9a-fA-F]{2})+)/g)){
  const nombre=nombrePDF(coincidencia[1]);
  if(nombre==='Encrypt')return {ok:false,error:'El PDF está protegido con contraseña. Adjunta una versión sin protección.'};
  if(NOMBRES_ACTIVOS.has(nombre))
   return {ok:false,error:'El PDF contiene funciones activas o archivos incorporados. Genera una versión sencilla del documento.'};
 }
 return {ok:true};
}

module.exports={validarPDF};
