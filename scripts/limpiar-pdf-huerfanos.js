'use strict';
require('dotenv').config();
const {pool}=require('../config/database');
const {directorioDocumentos,limpiarHuerfanos}=require('../services/almacen-documentos');

(async()=>{
 const dir=directorioDocumentos();
 if(!dir)throw Error('PHOTO_STORAGE_DIR debe apuntar al disco persistente antes de limpiar PDF.');
 const aplicar=process.argv.includes('--apply');
 const resumen=await limpiarHuerfanos(pool,{dir,aplicar});
 console.log(aplicar?'Limpieza ejecutada.':'Vista previa; no se borró ningún PDF.');
 console.table(resumen);
 if(resumen.errores)process.exitCode=1;
})().catch(error=>{console.error('No se pudo limpiar el disco:',error.message);process.exitCode=1;})
 .finally(()=>pool.end());
