'use strict';
require('dotenv').config();
const path=require('path'),express=require('express'),helmet=require('helmet'),cookieParser=require('cookie-parser');
const {pool}=require('./config/database');
const {directorioDocumentos,limpiarHuerfanos}=require('./services/almacen-documentos');
const app=express();app.disable('x-powered-by');
// En desarrollo ngrok se conecta desde loopback; permite limitar solicitudes por IP real.
app.set('trust proxy','loopback');
if(process.env.NODE_ENV==='production') {
 if(process.env.COOKIE_SECURE!=='true'||!String(process.env.APP_URL).startsWith('https://')) throw new Error('Producción requiere COOKIE_SECURE=true y APP_URL=https://...');
 app.set('trust proxy',1);
}
app.use(helmet({contentSecurityPolicy:{directives:{
 defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","https://fonts.googleapis.com"],
 fontSrc:["'self'","https://fonts.gstatic.com"],imgSrc:["'self'",'data:','blob:'],connectSrc:["'self'"],objectSrc:["'none'"],frameAncestors:["'none'"]
}}}));
app.use(express.json({limit:'48kb'}));app.use(cookieParser());
// Anti-CSRF: origen obligatorio para operaciones de escritura desde navegador.
app.use('/api',(req,res,next)=>{
 if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
  const origin=req.get('origin');
  if(!origin||origin!==process.env.APP_URL?.replace(/\/$/,''))return res.status(403).json({error:'Origen no autorizado'});
 }
 next();
});
app.get('/vendor/sweetalert2.min.css',(_req,res)=>res.sendFile(path.join(__dirname,'node_modules/sweetalert2/dist/sweetalert2.min.css')));
app.get('/vendor/sweetalert2.min.js',(_req,res)=>res.sendFile(path.join(__dirname,'node_modules/sweetalert2/dist/sweetalert2.min.js')));
// Solo se sirven imágenes desde assests; un Excel de importación no debe salir por HTTP.
app.use('/assests',(req,res,next)=>{
 let nombre;
 try{nombre=decodeURIComponent(req.path);}catch{return res.sendStatus(404);}
 return /\.(?:png|jpe?g|webp|gif|svg|ico)$/i.test(nombre)?next():res.sendStatus(404);
});
app.use(express.static(path.join(__dirname,'public'),{index:'index.html',extensions:false}));
app.get('/api/salud',async(req,res,next)=>{try{await pool.query('SELECT 1');res.json({ok:true});}catch(e){next(e);}});
app.use('/api/auth',require('./routes/auth'));
app.use('/api/responsable',require('./routes/responsable'));
app.use('/api/public',require('./routes/publico'));
app.use('/api/confirmacion',require('./routes/confirmacion'));
app.use('/api/admin',require('./routes/admin'));
app.use((req,res)=>res.status(404).json({error:'Ruta no encontrada'}));
app.use((err,req,res,next)=>{
 if(err.status===409||err.status===413)return res.status(err.status).json({error:err.message});
 if(err.code==='23505')return res.status(409).json({error:'No se pudo completar el registro. Contacta al responsable.'});
 if(err.code==='23503')return res.status(400).json({error:'El distrito o municipio seleccionado no está disponible'});
 if(err.code==='23514'||err.code==='22P02')return res.status(400).json({error:'Valores no válidos'});
 console.error(err);
 res.status(500).json({error:'Error interno. Comunica el incidente al administrador.'});
});
const port=Number(process.env.PORT)||3000;
app.listen(port,'0.0.0.0',()=>console.log(`COTS escuchando en puerto ${port} | UTF-8`));
if(directorioDocumentos()){
 const limpiar=async()=>{
  try{
   const resumen=await limpiarHuerfanos(pool);
   if(resumen.eliminados||resumen.errores)console.log('Limpieza de PDF huérfanos:',resumen);
  }catch(error){console.error('Falló la limpieza de PDF huérfanos:',error.code||error.message);}
  finally{const timer=setTimeout(limpiar,6*60*60*1000);timer.unref();}
 };
 const timer=setTimeout(limpiar,5*60*1000);timer.unref();
}
