'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const ARCHIVO_PDF=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i;
const ESPERA_MINIMA_MS=2*60*60*1000;
const esperar=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function directorioDocumentos(){
 const base=process.env.PHOTO_STORAGE_DIR;
 return base&&path.isAbsolute(base)?path.join(base,'documentos'):null;
}

async function borrarArchivo(dir,nombre){
 if(!ARCHIVO_PDF.test(nombre))return false;
 const archivo=path.join(dir,nombre);
 for(let intento=0;intento<4;intento++){
  try{await fs.unlink(archivo);return true;}
  catch(error){
   if(error.code==='ENOENT')return true;
   if(!['EBUSY','EPERM','EACCES'].includes(error.code)||intento===3)throw error;
   await esperar(150*(intento+1));
  }
 }
 return false;
}

async function borrarAnterior(pool,dir,nombre){
 if(!nombre||!ARCHIVO_PDF.test(nombre))return false;
 try{
  const {rows}=await pool.query('SELECT 1 FROM documentos_inscripcion WHERE archivo=$1 LIMIT 1',[nombre]);
  if(rows.length)return false;
  return await borrarArchivo(dir,nombre);
 }catch(error){
  console.error('No se pudo borrar el PDF anterior; se reintentará en la limpieza:',nombre,error.code||error.message);
  return false;
 }
}

async function limpiarHuerfanos(pool,{dir=directorioDocumentos(),aplicar=true,ahora=Date.now(),esperaMs=ESPERA_MINIMA_MS}={}){
 const resumen={revisados:0,elegibles:0,eliminados:0,errores:0};
 if(!dir||!path.isAbsolute(dir))return resumen;
 let entries;
 try{entries=await fs.readdir(dir,{withFileTypes:true});}
 catch(error){if(error.code==='ENOENT')return resumen;throw error;}
 // Si la consulta falla, no se borra ningún archivo.
 const {rows}=await pool.query('SELECT archivo FROM documentos_inscripcion');
 const referenciados=new Set(rows.map(row=>row.archivo));
 for(const entry of entries){
  if(!entry.isFile()||!ARCHIVO_PDF.test(entry.name))continue;
  resumen.revisados++;
  if(referenciados.has(entry.name))continue;
  try{
   const stat=await fs.lstat(path.join(dir,entry.name));
   if(!stat.isFile()||ahora-stat.mtimeMs<esperaMs)continue;
   // Se comprueba de nuevo justo antes del borrado por si cambió la base durante el recorrido.
   const vigente=await pool.query('SELECT 1 FROM documentos_inscripcion WHERE archivo=$1 LIMIT 1',[entry.name]);
   if(vigente.rows.length)continue;
   resumen.elegibles++;
   if(aplicar&&await borrarArchivo(dir,entry.name))resumen.eliminados++;
  }catch(error){
   if(error.code==='ENOENT')continue;
   resumen.errores++;
   console.error('No se pudo revisar un PDF huérfano:',entry.name,error.code||error.message);
  }
 }
 return resumen;
}

module.exports={directorioDocumentos,borrarAnterior,limpiarHuerfanos};
