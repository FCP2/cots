'use strict';
const express=require('express');
const {z}=require('zod');
const crypto=require('crypto');
const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const path=require('node:path');
const ExcelJS=require('exceljs');
const {ZipArchive}=require('archiver');
const {preparar,resolver,renderPDF,filename,fotoDisponible,title,normalizar}=require('../services/reporte-fichas');
const {pool}=require('../config/database');
const {auth,admin}=require('../middleware/auth');
const {token,hashToken,audit}=require('../utils');
const {claveConfigurada,cifrarCodigo,descifrarCodigo}=require('../utils/codigo-invitacion');
const {descifrarDatosBancarios}=require('../utils/datos-bancarios');
const {limit}=require('../middleware/limiter');
const {borrarAnterior}=require('../services/almacen-documentos');
const {validarPDF}=require('../services/validar-pdf');
const router=express.Router();
router.use(auth,admin);
const TIPOS_DOCUMENTO=new Set(['ine_frente','ine_reverso','acta_nacimiento','comprobante_domicilio','estado_cuenta','constancia_fiscal','curp_actualizada']);
const DOCUMENTOS_REPORTE=[
 ['ine_frente','INE frontal'],['ine_reverso','INE trasera'],['acta_nacimiento','Acta de nacimiento'],
 ['comprobante_domicilio','Comprobante de domicilio'],['estado_cuenta','Carátula bancaria'],
 ['constancia_fiscal','Constancia fiscal (opcional)'],['curp_actualizada','CURP actualizada']
];
const directorioFotos=()=>process.env.PHOTO_STORAGE_DIR&&path.isAbsolute(process.env.PHOTO_STORAGE_DIR)
 ?process.env.PHOTO_STORAGE_DIR:process.env.NODE_ENV==='production'?null:path.join(__dirname,'../private/fotos');
router.get('/resumen',async(req,res,next)=>{
 try{
  const [a,b,c]=await Promise.all([
   pool.query('SELECT count(*)::int AS total, count(*) FILTER (WHERE revisado=true)::int AS revisados FROM inscripciones WHERE eliminado_en IS NULL'),
   pool.query('SELECT count(DISTINCT distrito_numero)::int AS total FROM inscripciones WHERE eliminado_en IS NULL'),
   pool.query(`SELECT count(*)::int AS total FROM invitaciones WHERE eliminado_en IS NULL`)
  ]);
  res.json({registros:a.rows[0].total,revisados:a.rows[0].revisados,distritos:b.rows[0].total,invitaciones:c.rows[0].total});
 }catch(e){next(e);}
});
router.get('/invitaciones',async(req,res,next)=>{
 try{
  const {rows}=await pool.query(`SELECT i.id,i.destinatario_nombre,i.invitador_nombre,i.usos,i.max_usos,
   i.estado,i.creada_en,i.vence_en,
   (SELECT count(*)::int FROM inscripciones r WHERE r.invitacion_id=i.id AND r.eliminado_en IS NULL) AS inscritos,
   (SELECT count(*)::int FROM inscripciones r WHERE r.invitacion_id=i.id) AS total_inscritos
   FROM invitaciones i WHERE i.eliminado_en IS NULL ORDER BY i.creada_en DESC`);
  res.json(rows);
 }catch(e){next(e);}
});
router.get('/responsables',async(req,res,next)=>{
 try{
  const {rows}=await pool.query(`SELECT min(btrim(i.invitador_nombre)) AS nombre,
   count(DISTINCT i.id) FILTER (WHERE i.eliminado_en IS NULL)::int AS invitaciones,
   count(s.id)::int AS registros
   FROM invitaciones i LEFT JOIN inscripciones s ON s.invitacion_id=i.id AND s.eliminado_en IS NULL
   WHERE i.eliminado_en IS NULL OR s.id IS NOT NULL
   GROUP BY lower(btrim(i.invitador_nombre)) ORDER BY registros DESC,nombre`);
  res.set('Cache-Control','no-store').json(rows);
 }catch(e){next(e);}
});
router.get('/revision-presencia',async(req,res,next)=>{
 try{
  const {rows}=await pool.query(`SELECT p.usuario_id,p.inscripcion_id,
   concat_ws(' ',u.nombre,u.apellido_paterno,u.apellido_materno) AS admin_nombre,
   concat_ws(' ',s.nombre,s.apellido_paterno,s.apellido_materno) AS registro_nombre
   FROM presencia_revision_admin p JOIN usuarios u ON u.id=p.usuario_id AND u.estado='activo' AND u.rol='admin'
   JOIN inscripciones s ON s.id=p.inscripcion_id AND s.eliminado_en IS NULL
   WHERE p.actualizado_en>now()-interval '35 seconds'
   ORDER BY p.actualizado_en DESC`);
  res.set('Cache-Control','no-store').json({personas:rows});
 }catch(e){next(e);}
});
router.put('/revision-presencia',async(req,res,next)=>{
 const parsed=z.object({pestana_id:z.string().uuid(),inscripcion_id:z.coerce.number().int().positive()}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Marcador de revisión no válido.'});
 try{
  const {rows}=await pool.query(`WITH vencidas AS (
    DELETE FROM presencia_revision_admin WHERE actualizado_en<now()-interval '1 day'
   ) INSERT INTO presencia_revision_admin(usuario_id,pestana_id,inscripcion_id)
   SELECT $1,$2,$3 FROM inscripciones WHERE id=$3 AND eliminado_en IS NULL
   ON CONFLICT(usuario_id,pestana_id) DO UPDATE SET inscripcion_id=EXCLUDED.inscripcion_id,actualizado_en=now()
   RETURNING inscripcion_id`,[req.usuario.id,parsed.data.pestana_id,parsed.data.inscripcion_id]);
  if(!rows.length)return res.status(404).json({error:'Registro no encontrado.'});
  res.set('Cache-Control','no-store').json({ok:true});
 }catch(e){next(e);}
});
router.delete('/revision-presencia',async(req,res,next)=>{
 const parsed=z.object({pestana_id:z.string().uuid()}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Marcador de revisión no válido.'});
 try{
  await pool.query('DELETE FROM presencia_revision_admin WHERE usuario_id=$1 AND pestana_id=$2',
   [req.usuario.id,parsed.data.pestana_id]);
  res.set('Cache-Control','no-store').json({ok:true});
 }catch(e){next(e);}
});
router.get('/responsables/invitaciones',async(req,res,next)=>{
 const nombre=req.query.nombre;
 if(typeof nombre!=='string'||!nombre.trim()||nombre.length>250)
  return res.status(400).json({error:'Responsable no válido'});
 try{
  const {rows}=await pool.query(`SELECT id,destinatario_nombre,estado,creada_en,vence_en,codigo_cifrado
   FROM invitaciones WHERE lower(btrim(invitador_nombre))=lower(btrim($1)) AND eliminado_en IS NULL
   ORDER BY creada_en DESC,id DESC`,[nombre]);
  if(rows.some(x=>x.codigo_cifrado)&&!claveConfigurada())
   return res.status(503).json({error:'Falta configurar la clave de consulta de códigos'});
  res.set('Cache-Control','no-store').json(rows.map(x=>({
   id:x.id,destinatario_nombre:x.destinatario_nombre,estado:x.estado,
   creada_en:x.creada_en,vence_en:x.vence_en,
   codigo_invitacion:x.codigo_cifrado?descifrarCodigo(x.codigo_cifrado,x.id):null
  })));
 }catch(e){next(e);}
});
router.post('/invitaciones',limit({max:30}),async(req,res,next)=>{
 const schema=z.object({
  destinatario_nombre:z.string().trim().min(3).max(250),
  invitador_nombre:z.string().trim().min(3).max(250),
  dias_vigencia:z.coerce.number().int().min(1).max(365)
 });
 const parsed=schema.safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Verifica los datos de la invitación'});
 if(!claveConfigurada())return res.status(503).json({error:'Falta configurar la clave de consulta de códigos'});
 const p=parsed.data,raw=token();
 const codigo=crypto.randomBytes(8).toString('hex').toUpperCase().match(/.{1,4}/g).join('-');
 let c;
 try{
  c=await pool.connect();
  await c.query('BEGIN');
  const {rows}=await c.query(`INSERT INTO invitaciones
   (token_hash,codigo_hash,destinatario_nombre,invitador_nombre,max_usos,creado_por,vence_en)
   VALUES($1,$2,$3,$4,NULL,$5,now()+($6::int*interval '1 day')) RETURNING id,vence_en`,
   [hashToken(raw),hashToken(codigo),p.destinatario_nombre,p.invitador_nombre,req.usuario.id,p.dias_vigencia]);
  await c.query('UPDATE invitaciones SET codigo_cifrado=$2 WHERE id=$1',[rows[0].id,cifrarCodigo(codigo,rows[0].id)]);
  await audit(c,req.usuario.id,'CREAR','invitaciones',rows[0].id,{invitador:p.invitador_nombre,grupo:p.destinatario_nombre});
  await c.query('COMMIT');
  const appUrl=(process.env.APP_URL||'').replace(/\/$/,'');
  res.status(201).json({id:rows[0].id,vence_en:rows[0].vence_en,
   url:`${appUrl}/?confirmar=registro`,codigo_invitacion:codigo});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.post('/invitaciones/:id/revocar',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Invitación no válida'});
 let c;
 try{
  c=await pool.connect();
  await c.query('BEGIN');
  const {rows}=await c.query(`UPDATE invitaciones SET estado='revocada'
    WHERE id=$1 AND estado<>'revocada' AND eliminado_en IS NULL RETURNING id`,[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');return res.status(409).json({error:'Invitación revocada o inexistente'});}
  await audit(c,req.usuario.id,'REVOCAR','invitaciones',rows[0].id);
  await c.query('COMMIT');res.json({ok:true});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.patch('/invitaciones/:id',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Invitación no válida'});
 const fecha=z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/).refine(v=>{
  const d=new Date(`${v}T00:00:00Z`);return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===v;
 });
 const parsed=z.object({invitador_nombre:z.string().trim().min(3).max(250),vence_fecha:fecha.optional()}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Revisa el nombre y la fecha de vencimiento de la invitación'});
 let c;
 try{
  c=await pool.connect();
  await c.query('BEGIN');
  const {rows}=await c.query('SELECT id,invitador_nombre,vence_en FROM invitaciones WHERE id=$1 AND eliminado_en IS NULL FOR UPDATE',[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');return res.status(404).json({error:'Invitación no encontrada'});}
  const anterior=rows[0].invitador_nombre,nuevo=parsed.data.invitador_nombre;
  if(anterior!==nuevo){
   await c.query('UPDATE invitaciones SET invitador_nombre=$2 WHERE id=$1',[req.params.id,nuevo]);
   await audit(c,req.usuario.id,'EDITAR_RESPONSABLE','invitaciones',req.params.id,{anterior,nuevo});
  }
  let vence_en=rows[0].vence_en;
  if(parsed.data.vence_fecha){
   const actualizado=await c.query(`UPDATE invitaciones SET vence_en=(($2::date + interval '1 day') AT TIME ZONE 'America/Mexico_City')
    WHERE id=$1 RETURNING vence_en`,[req.params.id,parsed.data.vence_fecha]);
   vence_en=actualizado.rows[0].vence_en;
   await audit(c,req.usuario.id,'EDITAR_VENCIMIENTO','invitaciones',req.params.id,{anterior:rows[0].vence_en,nuevo:vence_en});
  }
  await c.query('COMMIT');res.json({ok:true,invitador_nombre:nuevo,vence_en});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.post('/invitaciones/:id/vincular-codigo',limit({max:20}),async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Invitación no válida'});
 const parsed=z.object({codigo_invitacion:z.string().trim().regex(/^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/i).transform(v=>v.toUpperCase())}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Código de invitación no válido'});
 if(!claveConfigurada())return res.status(503).json({error:'Falta configurar la clave de consulta de códigos'});
 let c;
 try{
  c=await pool.connect();await c.query('BEGIN');
  const {rows}=await c.query('SELECT id,codigo_hash,codigo_cifrado FROM invitaciones WHERE id=$1 AND eliminado_en IS NULL FOR UPDATE',[req.params.id]);
  const i=rows[0];
  if(!i){await c.query('ROLLBACK');return res.status(404).json({error:'Invitación no encontrada'});}
  if(i.codigo_cifrado){await c.query('ROLLBACK');return res.status(409).json({error:'Este código ya está disponible para consulta'});}
  if(i.codigo_hash!==hashToken(parsed.data.codigo_invitacion)){
   await c.query('ROLLBACK');return res.status(400).json({error:'El código no corresponde a esta invitación'});
  }
  await c.query('UPDATE invitaciones SET codigo_cifrado=$2 WHERE id=$1',[i.id,cifrarCodigo(parsed.data.codigo_invitacion,i.id)]);
  await audit(c,req.usuario.id,'VINCULAR_CODIGO','invitaciones',i.id);
  await c.query('COMMIT');res.json({ok:true});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.delete('/invitaciones/:id',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Invitación no válida'});
 const parsed=z.object({eliminar_registros:z.boolean()}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Indica si deseas eliminar sus registros'});
 let c;
 try{
  c=await pool.connect();
  await c.query('BEGIN');
  const {rows}=await c.query('SELECT id FROM invitaciones WHERE id=$1 AND eliminado_en IS NULL FOR UPDATE',[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');return res.status(404).json({error:'Invitación no encontrada'});}
  let registros_eliminados=0;
  if(parsed.data.eliminar_registros){
   const deleted=await c.query('DELETE FROM inscripciones WHERE invitacion_id=$1',[req.params.id]);
   registros_eliminados=deleted.rowCount;
  }
  await c.query("UPDATE invitaciones SET estado='revocada',eliminado_en=now() WHERE id=$1",[req.params.id]);
  await audit(c,req.usuario.id,'ELIMINAR','invitaciones',req.params.id,{eliminar_registros:parsed.data.eliminar_registros,registros_eliminados});
  await c.query('COMMIT');res.json({ok:true,registros_eliminados});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.get('/inscripciones',async(req,res,next)=>{
 try{
  const {invitacion_id:id,pagina:paginaParam='1',orden='creado_en',direccion='desc',buscar='',fecha_desde='',fecha_hasta='',documentos='',tipo_documento='',estado_documento=''}=req.query;
  if(id!==undefined&&!/^\d+$/.test(String(id)))return res.status(400).json({error:'Filtro de invitación inválido'});
  if(!/^[1-9]\d{0,8}$/.test(String(paginaParam)))return res.status(400).json({error:'Página inválida'});
  if(typeof buscar!=='string'||buscar.length>100)return res.status(400).json({error:'La búsqueda debe tener como máximo 100 caracteres.'});
  const fechaValida=valor=>valor===''||(typeof valor==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(valor)&&!Number.isNaN(Date.parse(`${valor}T00:00:00Z`))&&new Date(`${valor}T00:00:00Z`).toISOString().slice(0,10)===valor);
  if(!fechaValida(fecha_desde)||!fechaValida(fecha_hasta)||fecha_desde&&fecha_hasta&&fecha_desde>fecha_hasta)return res.status(400).json({error:'Rango de fechas inválido'});
  if(typeof documentos!=='string'||documentos!==''&&!/^[0-7]$/.test(documentos))return res.status(400).json({error:'Cantidad de documentos inválida'});
  if(typeof tipo_documento!=='string'||typeof estado_documento!=='string'||
   (tipo_documento!==''&&!TIPOS_DOCUMENTO.has(tipo_documento))||
   (tipo_documento===''&&estado_documento!=='')||
   (tipo_documento!==''&&!['faltante','adjunto'].includes(estado_documento)))
   return res.status(400).json({error:'Filtro de documento inválido'});
  const columnas={nombre:"concat_ws(' ',s.nombre,s.apellido_paterno,s.apellido_materno)",curp_mascarada:'s.curp',distrito_numero:'s.distrito_numero',seccion_electoral:'s.seccion_electoral',referente:"concat_ws(' ',s.referente_nombre,s.referente_apellido_paterno,s.referente_apellido_materno)",invitador_nombre:'i.invitador_nombre',creado_en:'s.creado_en',documentos_count:'docs.documentos_count'};
  if(typeof orden!=='string'||typeof direccion!=='string'||!Object.hasOwn(columnas,orden)||!['asc','desc'].includes(direccion))return res.status(400).json({error:'Orden inválido'});
  const filtro=id||null;
  const terminos=buscar.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const texto=`translate(lower(concat_ws(' ',s.id::text,s.nombre,s.apellido_paterno,s.apellido_materno,s.curp,s.telefono,s.correo_electronico,s.seccion_electoral,s.referente_nombre,s.referente_apellido_paterno,s.referente_apellido_materno,i.invitador_nombre)), 'áéíóúüñ', 'aeiouun')`;
  const condiciones=params=>{
   const partes=['s.eliminado_en IS NULL','($1::bigint IS NULL OR s.invitacion_id=$1)'];
   if(terminos.length){params.push(terminos);partes.push(`NOT EXISTS (SELECT 1 FROM unnest($${params.length}::text[]) AS tokens(termino) WHERE position(termino in ${texto})=0)`);}
   if(fecha_desde){params.push(fecha_desde);partes.push(`s.creado_en >= ($${params.length}::date::timestamp AT TIME ZONE 'America/Mexico_City')`);}
   if(fecha_hasta){params.push(fecha_hasta);partes.push(`s.creado_en < (($${params.length}::date + 1)::timestamp AT TIME ZONE 'America/Mexico_City')`);}
   if(documentos!==''){params.push(Number(documentos));partes.push(`docs.documentos_count=$${params.length}`);}
   if(tipo_documento){
    params.push(tipo_documento);
    partes.push(`${estado_documento==='faltante'?'NOT ':''}EXISTS (SELECT 1 FROM documentos_inscripcion filtro_doc WHERE filtro_doc.inscripcion_id=s.id AND filtro_doc.tipo=$${params.length})`);
   }
   return partes.join(' AND ');
  };
  const contarParams=[filtro],contarWhere=condiciones(contarParams);
  const documentosJoin=`LEFT JOIN LATERAL (SELECT count(*)::int AS documentos_count FROM documentos_inscripcion doc WHERE doc.inscripcion_id=s.id) docs ON true`;
  const conteo=await pool.query(`SELECT count(*)::int AS total FROM inscripciones s ${terminos.length?'JOIN invitaciones i ON i.id=s.invitacion_id':''} ${documentos!==''?documentosJoin:''} WHERE ${contarWhere}`,contarParams);
  const total=conteo.rows[0].total,paginas=Math.max(1,Math.ceil(total/20)),pagina=Math.min(Number(paginaParam),paginas);
  const datosParams=[filtro,(pagina-1)*20],datosWhere=condiciones(datosParams);
  const {rows}=await pool.query(`SELECT s.id,s.nombre,s.apellido_paterno,s.apellido_materno,s.edad,
    s.telefono,s.correo_electronico,s.distrito_numero,s.seccion_electoral,
    s.referente_nombre,s.referente_apellido_paterno,s.referente_apellido_materno,
    s.creado_en,s.invitacion_id,s.version_captura,s.revisado,s.revisado_en,i.invitador_nombre,
    ultima.accion AS ultima_revision_accion,ultima.creado_en AS ultima_revision_en,
    ultima.usuario_id AS ultimo_admin_id,ultima.admin_nombre AS ultimo_admin_nombre,
    COALESCE(substring(s.curp,1,4)||'**********'||right(s.curp,4),'No proporcionada') AS curp_mascarada,
    d.cabecera,
    docs.documentos_count
    FROM inscripciones s JOIN invitaciones i ON i.id=s.invitacion_id
    JOIN distritos_federales d ON d.numero=s.distrito_numero
    ${documentosJoin}
    LEFT JOIN LATERAL (
     SELECT a.accion,a.creado_en,a.usuario_id,
      concat_ws(' ',u.nombre,u.apellido_paterno,u.apellido_materno) AS admin_nombre
     FROM auditoria a LEFT JOIN usuarios u ON u.id=a.usuario_id
     WHERE a.entidad='inscripciones' AND a.entidad_id=s.id
      AND a.accion IN ('APROBAR_REVISION','REABRIR_REVISION','REVOCAR_DOCUMENTO','REEMPLAZAR_DOCUMENTO','AGREGAR_DOCUMENTO')
     ORDER BY a.creado_en DESC,a.id DESC LIMIT 1
    ) ultima ON true
    WHERE ${datosWhere}
    ORDER BY ${columnas[orden]} ${direccion.toUpperCase()} NULLS LAST,s.id DESC
    LIMIT 20 OFFSET $2`,datosParams);
  res.set('Cache-Control','no-store').json({registros:rows,total,pagina,paginas});
 }catch(e){next(e);}
});
router.get('/inscripciones/:id/ficha',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Inscripción no válida'});
 try{
  const {rows}=await pool.query(`SELECT s.nombre,s.apellido_paterno,s.apellido_materno,
   f.nivel_estudios,f.estatus_estudios,f.cursos,COALESCE(f.sin_experiencia_laboral,false) AS sin_experiencia_laboral,
   (f.inscripcion_id IS NOT NULL) AS tiene_ficha,(f.foto_archivo IS NOT NULL) AS tiene_foto
   FROM inscripciones s LEFT JOIN fichas_curriculares f ON f.inscripcion_id=s.id
   WHERE s.id=$1 AND s.eliminado_en IS NULL`,[req.params.id]);
  if(!rows.length)return res.status(404).json({error:'Inscripción no encontrada'});
  const experiencias=await pool.query(`SELECT puesto,institucion,periodo_inicio,periodo_fin
   FROM experiencias_laborales WHERE inscripcion_id=$1 ORDER BY orden`,[req.params.id]);
  res.set('Cache-Control','private, no-store').json({registro:rows[0],experiencias:experiencias.rows});
 }catch(e){next(e);}
});
router.patch('/inscripciones/:id/revision',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Inscripción no válida'});
 const parsed=z.object({revisado:z.boolean()}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Indica el estado de revisión.'});
 let c;
 try{
  c=await pool.connect();await c.query('BEGIN');
  const {rows}=await c.query('SELECT id,revisado,version_captura FROM inscripciones WHERE id=$1 AND eliminado_en IS NULL FOR UPDATE',[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');return res.status(404).json({error:'Registro no encontrado.'});}
  if(parsed.data.revisado&&!rows[0].version_captura){await c.query('ROLLBACK');return res.status(409).json({error:'Este registro no tiene ficha curricular para revisar.'});}
  if(parsed.data.revisado){
   const docs=await c.query('SELECT EXISTS(SELECT 1 FROM documentos_inscripcion WHERE inscripcion_id=$1) AS disponibles',[req.params.id]);
   if(!docs.rows[0].disponibles){await c.query('ROLLBACK');return res.status(409).json({error:'El registro aún no tiene documentos PDF para revisar.'});}
  }
  if(rows[0].revisado===parsed.data.revisado){await c.query('ROLLBACK');return res.status(409).json({error:'El estado de revisión ya cambió. Actualiza la tabla.'});}
  const actualizado=await c.query(`UPDATE inscripciones SET revisado=$2::boolean,
   revisado_en=CASE WHEN $2::boolean THEN now() ELSE NULL END,
   revisado_por=CASE WHEN $2::boolean THEN $3::bigint ELSE NULL END
   WHERE id=$1 RETURNING revisado,revisado_en`,
   [req.params.id,parsed.data.revisado,req.usuario.id]);
  await audit(c,req.usuario.id,parsed.data.revisado?'APROBAR_REVISION':'REABRIR_REVISION','inscripciones',req.params.id);
  await c.query('COMMIT');res.set('Cache-Control','no-store').json({ok:true,...actualizado.rows[0]});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.get('/inscripciones/:id/documentos',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Inscripción no válida'});
 try{
  const {rows:registro}=await pool.query('SELECT id FROM inscripciones WHERE id=$1 AND eliminado_en IS NULL',[req.params.id]);
  if(!registro.length)return res.status(404).json({error:'Inscripción no encontrada'});
  const {rows}=await pool.query('SELECT tipo,bytes,actualizado_en FROM documentos_inscripcion WHERE inscripcion_id=$1 ORDER BY tipo',[req.params.id]);
  const {rows:historial}=await pool.query(`SELECT DISTINCT detalle->>'tipo' AS tipo FROM auditoria
   WHERE entidad='inscripciones' AND entidad_id=$1 AND accion='REVOCAR_DOCUMENTO' AND detalle ? 'tipo'`,[req.params.id]);
  res.set('Cache-Control','private, no-store').json({documentos:rows,revocados:historial.map(row=>row.tipo)});
 }catch(e){next(e);}
});
router.put('/inscripciones/:id/documentos/:tipo',express.raw({type:'application/pdf',limit:'10mb'}),async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id)||!TIPOS_DOCUMENTO.has(req.params.tipo))
  return res.status(400).json({error:'Documento no válido.'});
 const data=req.body;
 const validacion=validarPDF(data,req.get('content-type'));
 if(!validacion.ok)return res.status(400).json({error:validacion.error});
 const base=directorioFotos();
 if(!base||(process.env.NODE_ENV==='production'&&!(await fs.stat(base).catch(()=>null))?.isDirectory()))
  return res.status(503).json({error:'El disco de documentos no está disponible.'});
 const dir=path.join(base,'documentos'),archivo=`${crypto.randomUUID()}.pdf`,destino=path.join(dir,archivo);
 let c,confirmado=false;
 try{
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(destino,data,{flag:'wx',mode:0o600});
  c=await pool.connect();await c.query('BEGIN');
  const {rows}=await c.query('SELECT id,revisado FROM inscripciones WHERE id=$1 AND eliminado_en IS NULL AND version_captura IS NOT NULL FOR UPDATE',[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');await fs.unlink(destino);return res.status(404).json({error:'Registro no encontrado.'});}
  const anterior=await c.query('SELECT archivo FROM documentos_inscripcion WHERE inscripcion_id=$1 AND tipo=$2 FOR UPDATE',
   [req.params.id,req.params.tipo]);
  await c.query(`INSERT INTO documentos_inscripcion(inscripcion_id,tipo,archivo,bytes) VALUES($1,$2,$3,$4)
   ON CONFLICT(inscripcion_id,tipo) DO UPDATE SET archivo=EXCLUDED.archivo,bytes=EXCLUDED.bytes,actualizado_en=now()`,
   [req.params.id,req.params.tipo,archivo,data.length]);
  const reabierto=Boolean(rows[0].revisado);
  if(reabierto)await c.query('UPDATE inscripciones SET revisado=false,revisado_en=NULL,revisado_por=NULL WHERE id=$1',[req.params.id]);
  const agregado=!anterior.rows.length;
  await audit(c,req.usuario.id,agregado?'AGREGAR_DOCUMENTO':'REEMPLAZAR_DOCUMENTO','inscripciones',req.params.id,{tipo:req.params.tipo,reabierto});
  await c.query('COMMIT');confirmado=true;
  const archivo_anterior_eliminado=agregado?null:await borrarAnterior(pool,dir,anterior.rows[0].archivo);
  res.set('Cache-Control','no-store').json({ok:true,agregado,reabierto,archivo_anterior_eliminado});
 }catch(e){if(c&&!confirmado)await c.query('ROLLBACK').catch(()=>{});if(!confirmado)await fs.unlink(destino).catch(()=>{});next(e);}
 finally{c?.release();}
});
router.delete('/inscripciones/:id/documentos/:tipo',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id)||!TIPOS_DOCUMENTO.has(req.params.tipo))
  return res.status(400).json({error:'Documento no válido.'});
 const parsed=z.object({observacion:z.string().trim().min(5).max(1000)}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Escribe el motivo de revocación (entre 5 y 1000 caracteres).'});
 const base=directorioFotos();
 if(!base||(process.env.NODE_ENV==='production'&&!(await fs.stat(base).catch(()=>null))?.isDirectory()))
  return res.status(503).json({error:'El disco de documentos no está disponible.'});
 let c;
 try{
  c=await pool.connect();await c.query('BEGIN');
  const {rows}=await c.query('SELECT id,revisado FROM inscripciones WHERE id=$1 AND eliminado_en IS NULL FOR UPDATE',[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');return res.status(404).json({error:'Registro no encontrado.'});}
  const eliminado=await c.query(`DELETE FROM documentos_inscripcion WHERE inscripcion_id=$1 AND tipo=$2 RETURNING archivo`,
   [req.params.id,req.params.tipo]);
  if(!eliminado.rows.length){await c.query('ROLLBACK');return res.status(404).json({error:'Este PDF ya no está adjunto al registro.'});}
  const reabierto=Boolean(rows[0].revisado);
  if(reabierto)await c.query(`UPDATE inscripciones SET revisado=false,revisado_en=NULL,revisado_por=NULL WHERE id=$1`,[req.params.id]);
  await audit(c,req.usuario.id,'REVOCAR_DOCUMENTO','inscripciones',req.params.id,
   {tipo:req.params.tipo,reabierto,observacion:parsed.data.observacion});
  await c.query('COMMIT');
  const archivo_eliminado=await borrarAnterior(pool,path.join(base,'documentos'),eliminado.rows[0].archivo);
  res.set('Cache-Control','no-store').json({ok:true,reabierto,archivo_eliminado});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.delete('/inscripciones/:id/documentos',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Inscripción no válida.'});
 const parsed=z.object({
  tipos:z.array(z.enum([...TIPOS_DOCUMENTO])).min(1).max(TIPOS_DOCUMENTO.size)
   .refine(tipos=>new Set(tipos).size===tipos.length),
  observacion:z.string().trim().min(5).max(1000)
 }).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Selecciona documentos distintos y escribe una observación de 5 a 1000 caracteres.'});
 const base=directorioFotos();
 if(!base||(process.env.NODE_ENV==='production'&&!(await fs.stat(base).catch(()=>null))?.isDirectory()))
  return res.status(503).json({error:'El disco de documentos no está disponible.'});
 let c;
 try{
  c=await pool.connect();await c.query('BEGIN');
  const {rows}=await c.query('SELECT id,revisado FROM inscripciones WHERE id=$1 AND eliminado_en IS NULL FOR UPDATE',[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');return res.status(404).json({error:'Registro no encontrado.'});}
  const eliminados=await c.query(`DELETE FROM documentos_inscripcion
   WHERE inscripcion_id=$1 AND tipo=ANY($2::text[]) RETURNING tipo,archivo`,[req.params.id,parsed.data.tipos]);
  if(eliminados.rows.length!==parsed.data.tipos.length){
   await c.query('ROLLBACK');return res.status(409).json({error:'La lista de PDF cambió. Abre los adjuntos de nuevo antes de revocar.'});
  }
  const reabierto=Boolean(rows[0].revisado);
  if(reabierto)await c.query('UPDATE inscripciones SET revisado=false,revisado_en=NULL,revisado_por=NULL WHERE id=$1',[req.params.id]);
  for(const doc of eliminados.rows)await audit(c,req.usuario.id,'REVOCAR_DOCUMENTO','inscripciones',req.params.id,
   {tipo:doc.tipo,reabierto,observacion:parsed.data.observacion});
  await c.query('COMMIT');
  const archivos=await Promise.all(eliminados.rows.map(doc=>borrarAnterior(pool,path.join(base,'documentos'),doc.archivo)));
  res.set('Cache-Control','no-store').json({ok:true,revocados:eliminados.rows.map(doc=>doc.tipo),reabierto,
   archivos_eliminados:archivos.filter(Boolean).length,archivos_pendientes:archivos.filter(valor=>!valor).length});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
router.get('/inscripciones/:id/documentos/:tipo',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id)||!TIPOS_DOCUMENTO.has(req.params.tipo))
  return res.status(400).json({error:'Documento no válido'});
 try{
  const {rows}=await pool.query(`SELECT doc.archivo FROM documentos_inscripcion doc
   JOIN inscripciones s ON s.id=doc.inscripcion_id AND s.eliminado_en IS NULL
   WHERE doc.inscripcion_id=$1 AND doc.tipo=$2`,[req.params.id,req.params.tipo]);
  const archivo=rows[0]?.archivo;
  if(!archivo||!/^[0-9a-f-]{36}\.pdf$/.test(archivo))return res.sendStatus(404);
  const base=directorioFotos();
  if(!base)return res.sendStatus(503);
  const destino=path.join(base,'documentos',archivo);
  if(!(await fs.stat(destino).catch(()=>null))?.isFile())return res.sendStatus(404);
  const csp=String(res.getHeader('Content-Security-Policy')||'');
  if(csp)res.set('Content-Security-Policy',csp.replace(/frame-ancestors 'none'/i,"frame-ancestors 'self'"));
  res.set({'Cache-Control':'private, no-store','Content-Disposition':'inline; filename="documento.pdf"'});
  res.type('application/pdf').sendFile(destino);
 }catch(e){next(e);}
});
router.get('/inscripciones/:id/foto',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Inscripción no válida'});
 try{
  const {rows}=await pool.query(`SELECT f.foto_archivo FROM inscripciones s
   JOIN fichas_curriculares f ON f.inscripcion_id=s.id
   WHERE s.id=$1 AND s.eliminado_en IS NULL`,[req.params.id]);
  const name=rows[0]?.foto_archivo;
  if(!name||!/^[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(name))return res.sendStatus(404);
  const dir=directorioFotos();
  if(!dir||!(await fs.stat(dir).catch(()=>null))?.isDirectory())return res.sendStatus(503);
  res.set('Cache-Control','private, no-store');res.type(path.extname(name));res.sendFile(path.join(dir,name));
 }catch(e){next(e);}
});
router.delete('/inscripciones/:id',async(req,res,next)=>{
 if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Inscripción no válida'});
 let c;
 try{
  c=await pool.connect();
  await c.query('BEGIN');
  const {rows}=await c.query(`UPDATE inscripciones SET eliminado_en=now()
   WHERE id=$1 AND eliminado_en IS NULL RETURNING id,invitacion_id`,[req.params.id]);
  if(!rows.length){await c.query('ROLLBACK');return res.status(404).json({error:'La inscripción no existe o ya fue eliminada'});}
  await audit(c,req.usuario.id,'ELIMINAR','inscripciones',rows[0].id,{invitacion_id:rows[0].invitacion_id});
  await c.query('COMMIT');
  res.json({ok:true,id:rows[0].id});
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});next(e);}finally{c?.release();}
});
async function consultarDatosLayout(ids=null){
 const {rows}=await pool.query(`SELECT s.id,s.apellido_paterno,s.apellido_materno,s.nombre,s.curp,
   s.rfc,s.homoclave,s.seccion_electoral,s.correo_electronico,s.telefono,s.distrito_numero,
   a.fecha_nacimiento,a.sexo,a.nacionalidad,a.calle,a.numero_exterior,a.numero_interior,
   a.colonia,a.codigo_postal,COALESCE(m.nombre,a.municipio) AS municipio,a.estado,a.clave_elector,
   a.anio_registro_ine,a.anio_vencimiento_ine,a.lugar_nacimiento,a.telefono_fijo,
   a.facebook,a.instagram,a.twitter,a.tiktok,a.entidad_ine,a.datos_bancarios_cifrados
   FROM inscripciones s
   LEFT JOIN datos_refuerzo_inscripcion a ON a.inscripcion_id=s.id
   LEFT JOIN municipios_edomex m ON m.id=s.id_municipio
   WHERE s.eliminado_en IS NULL AND s.version_captura IS NOT NULL
    AND ($1::bigint[] IS NULL OR s.id=ANY($1::bigint[]))
   ORDER BY s.distrito_numero,s.seccion_electoral,s.apellido_paterno,s.apellido_materno,s.nombre,s.id`,[ids]);
 return rows;
}
function crearLibroLayout(rows,{normalizar=false}={}){
  const book=new ExcelJS.Workbook();book.creator='PROPUESTA COTS';
  const sheet=book.addWorksheet('LayoutCotRefuerzo',{views:[{state:'frozen',ySplit:1,xSplit:4}]});
  const headers=['NUMERO CONSECUTIVO','PRIMER APELLIDO','SEGUNDO APELLIDO','NOMBRE (S)','FECHA DE NACIMIENTO','SEXO','NACIONALIDAD','CALLE','NUMERO EXTERIOR *','NUMERO INTERIOR','COLONIA','CODIGO POSTAL','MUNICIPIO','ESTADO','CLAVE DE ELECTOR','CURP','AÑO DE REGISTRO INE','AÑO DE VENCIMIENTO INE','LUGAR DE NACIMIENTO','RFC','SECCION DE LA INE','CORREO ELECTRONICO*','TELEFONO CELULAR*','TELEFONO FIJO','FACEBOOK','INSTAGRAM','TWITTER','TIKTOK','BANCO*','CLABE INTERBANCARIA*','CUENTA BANCARIA*','SUCURSAL BANCARIA','ENTIDAD*','DISTRITO*','TITULAR* (NOMBRE COMPLETO DEL TITULAR)'];
  sheet.columns=headers.map(header=>({header,width:Math.min(40,Math.max(17,header.length+3))}));
  const header=sheet.getRow(1);header.height=38;
  header.eachCell(cell=>{cell.font={bold:true,color:{argb:'FFFFFFFF'}};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF691C32'}};cell.alignment={vertical:'middle',wrapText:true};});
  const valor=value=>value==null?'':String(value);
  const texto=value=>normalizar?title(value):valor(value);
  for(const [index,x] of rows.entries()){
   let bank={};
   if(x.datos_bancarios_cifrados){
    try{bank=descifrarDatosBancarios(x.datos_bancarios_cifrados);}
    catch{throw Object.assign(new Error('No se pudo leer la información bancaria protegida. Verifica la clave de cifrado antes de generar el reporte.'),{code:'BANK_DECRYPT'});}
   }
   const fecha=x.fecha_nacimiento?new Date(x.fecha_nacimiento):null;
   const row=sheet.addRow([index+1,texto(x.apellido_paterno),texto(x.apellido_materno),texto(x.nombre),
    fecha&&Number.isFinite(+fecha)?fecha:'',texto(x.sexo),texto(x.nacionalidad),texto(x.calle),valor(x.numero_exterior),
    valor(x.numero_interior),valor(x.colonia),valor(x.codigo_postal),texto(x.municipio),texto(x.estado),
    valor(x.clave_elector),valor(x.curp),valor(x.anio_registro_ine),valor(x.anio_vencimiento_ine),
    texto(x.lugar_nacimiento),x.rfc?`${x.rfc}${x.homoclave||''}`:'',valor(x.seccion_electoral),
    valor(x.correo_electronico),valor(x.telefono),valor(x.telefono_fijo),valor(x.facebook),valor(x.instagram),
    valor(x.twitter),valor(x.tiktok),valor(bank.banco),valor(bank.clabe_interbancaria),valor(bank.cuenta_bancaria),
    valor(bank.sucursal_bancaria),texto(x.entidad_ine),x.distrito_numero==null?'':Number(x.distrito_numero),texto(bank.titular)]);
   row.getCell(5).numFmt='dd/mm/yyyy';
   for(const col of [12,15,16,17,18,20,21,23,24,30,31])row.getCell(col).numFmt='@';
  }
  sheet.autoFilter={from:'A1',to:'AI1'};
  return book;
}
function agregarRevisionGrafias(book,fichas){
 const analisis=preparar(fichas),porId=new Map(fichas.map(f=>[String(f.id),f]));
 const avisos=[],pares=new Set();
 const incluir=(idA,idB,motivo)=>{
  const ids=[String(idA),String(idB)].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  if(pares.has(ids.join(':')))return;
  const a=porId.get(ids[0]),b=porId.get(ids[1]);
  if(!a||!b||a.nombre_completo===b.nombre_completo)return;
  pares.add(ids.join(':'));
  avisos.push([ids[0],a.nombre_completo,ids[1],b.nombre_completo,motivo]);
 };
 for(const grupo of analisis.duplicates)for(const id of grupo.omitidos_ids)
  incluir(grupo.conservado_id,id,'Identificador repetido; verificar grafía');
 for(const grupo of analisis.groups)for(let i=0;i<grupo.registros.length;i++)
  for(let j=i+1;j<grupo.registros.length;j++)
   incluir(grupo.registros[i].id,grupo.registros[j].id,'Nombres similares; verificar si son la misma persona');
 if(!avisos.length)return;
 const sheet=book.addWorksheet('Revisión de grafías');
 sheet.columns=[{header:'ID 1',width:15},{header:'Nombre registrado 1',width:38},
  {header:'ID 2',width:15},{header:'Nombre registrado 2',width:38},{header:'Motivo para revisión',width:55}];
 for(const aviso of avisos)sheet.addRow(aviso);
 sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
 sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF691C32'}};
 sheet.autoFilter={from:'A1',to:'E1'};
}
router.get('/reportes/layout-cot-refuerzo.xlsx',async(req,res,next)=>{
 try{
  const rows=await consultarDatosLayout();
  const book=crearLibroLayout(rows);
  res.set({'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
   'Content-Disposition':'attachment; filename="reporte-final-layout-cot-refuerzo.xlsx"','Cache-Control':'no-store'});
  res.send(Buffer.from(await book.xlsx.writeBuffer()));
 }catch(e){if(e.code==='BANK_DECRYPT')return res.status(503).json({error:e.message});next(e);}
});
const rangoModificaciones=z.object({desde:z.string().datetime({offset:true}),hasta:z.string().datetime({offset:true})});
const rangoModificacionesValido=valor=>valor.success&&new Date(valor.data.desde)<new Date(valor.data.hasta);
const eventosModificacionesSQL=`WITH eventos AS (
    SELECT a.entidad_id AS inscripcion_id,a.creado_en AS fecha,a.accion,a.detalle->>'tipo' AS tipo,
     a.usuario_id,a.id AS movimiento_id
    FROM auditoria a
    WHERE a.entidad='inscripciones' AND a.accion IN
     ('INSCRIPCION_COMPLETADA','AGREGAR_DOCUMENTO','REEMPLAZAR_DOCUMENTO','REVOCAR_DOCUMENTO',
      'CARGAR_DOCUMENTO_PERSONA','REEMPLAZAR_DOCUMENTO_PERSONA','CARGAR_FOTO_PERSONA','REEMPLAZAR_FOTO_PERSONA')
     AND a.creado_en >= $1::timestamptz AND a.creado_en < $2::timestamptz
    UNION ALL
    SELECT d.inscripcion_id,d.actualizado_en,'PDF_HISTORICO',d.tipo,NULL::bigint,0::bigint
    FROM documentos_inscripcion d
    WHERE d.actualizado_en >= $1::timestamptz AND d.actualizado_en < $2::timestamptz
     AND NOT EXISTS (
      SELECT 1 FROM auditoria a WHERE a.entidad='inscripciones' AND a.entidad_id=d.inscripcion_id
       AND a.detalle->>'tipo'=d.tipo
       AND a.accion IN ('AGREGAR_DOCUMENTO','REEMPLAZAR_DOCUMENTO','CARGAR_DOCUMENTO_PERSONA','REEMPLAZAR_DOCUMENTO_PERSONA')
       AND a.creado_en BETWEEN d.actualizado_en-interval '1 minute' AND d.actualizado_en+interval '1 minute'
     )
   )`;
const etiquetasModificacion={
 INSCRIPCION_COMPLETADA:'Formulario guardado de nuevo (sin detalle de campos)',
 AGREGAR_DOCUMENTO:'PDF cargado por administración',REEMPLAZAR_DOCUMENTO:'PDF reemplazado por administración',
 REVOCAR_DOCUMENTO:'PDF revocado por administración',
 CARGAR_DOCUMENTO_PERSONA:'PDF cargado desde el formulario',
 REEMPLAZAR_DOCUMENTO_PERSONA:'PDF reemplazado desde el formulario',
 CARGAR_FOTO_PERSONA:'Fotografía cargada desde el formulario',
 REEMPLAZAR_FOTO_PERSONA:'Fotografía reemplazada desde el formulario',
 PDF_HISTORICO:'PDF actualizado; origen anterior sin auditoría'
};
const nombresDocumentoModificacion=Object.fromEntries(DOCUMENTOS_REPORTE);
router.get('/reportes/modificaciones',async(req,res,next)=>{
 const parsed=rangoModificaciones.extend({pagina:z.coerce.number().int().min(1).max(100000).default(1)}).strict().safeParse(req.query);
 if(!rangoModificacionesValido(parsed))return res.status(400).json({error:'Selecciona un rango válido de fecha y hora.'});
 try{
  const {rows}=await pool.query(`${eventosModificacionesSQL}, agrupados AS (
   SELECT inscripcion_id,max(fecha) AS ultima_en,count(*)::int AS movimientos,
    array_agg(DISTINCT (accion||':'||coalesce(tipo,''))) AS tipos
   FROM eventos GROUP BY inscripcion_id
  ), ultimos AS (
   SELECT DISTINCT ON (inscripcion_id) inscripcion_id,accion,tipo,usuario_id
   FROM eventos ORDER BY inscripcion_id,fecha DESC,movimiento_id DESC
  )
  SELECT s.id,concat_ws(' ',s.nombre,s.apellido_paterno,s.apellido_materno) AS nombre_completo,
   i.invitador_nombre,s.distrito_numero,s.seccion_electoral,s.revisado,
   g.ultima_en,g.movimientos,g.tipos,u.accion AS ultima_accion,u.tipo AS ultimo_tipo,
   CASE WHEN u.usuario_id IS NOT NULL THEN concat_ws(' ',admin.nombre,admin.apellido_paterno,admin.apellido_materno)
    ELSE NULL END AS ultimo_admin_nombre,
   COALESCE(docs.cantidad,0)::int AS pdf_actuales,count(*) OVER()::int AS total
  FROM agrupados g JOIN inscripciones s ON s.id=g.inscripcion_id AND s.eliminado_en IS NULL
  JOIN invitaciones i ON i.id=s.invitacion_id
  JOIN ultimos u ON u.inscripcion_id=s.id
  LEFT JOIN usuarios admin ON admin.id=u.usuario_id
  LEFT JOIN LATERAL (SELECT count(*)::int AS cantidad FROM documentos_inscripcion d WHERE d.inscripcion_id=s.id) docs ON true
  ORDER BY g.ultima_en DESC,s.id DESC LIMIT 20 OFFSET $3`,
  [parsed.data.desde,parsed.data.hasta,(parsed.data.pagina-1)*20]);
  res.set('Cache-Control','private, no-store').json({
   pagina:parsed.data.pagina,porPagina:20,total:rows[0]?.total||0,
   registros:rows.map(({total,tipos,ultima_accion,ultimo_tipo,...r})=>({
    ...r,ultimo_cambio:etiquetasModificacion[ultima_accion],
    ultimo_documento:nombresDocumentoModificacion[ultimo_tipo]||null,
    cambios:[...new Set(tipos.map(t=>{
     const [accion,tipo]=t.split(':');
     return `${etiquetasModificacion[accion]}${tipo?` · ${nombresDocumentoModificacion[tipo]||tipo}`:''}`;
    }))]
   }))
  });
 }catch(e){next(e);}
});
router.get('/reportes/modificaciones.xlsx',async(req,res,next)=>{
 const parsed=rangoModificaciones.strict().safeParse(req.query);
 if(!rangoModificacionesValido(parsed))return res.status(400).json({error:'Selecciona un rango válido de fecha y hora.'});
 try{
  const {rows}=await pool.query(`${eventosModificacionesSQL}
   SELECT e.inscripcion_id,e.fecha,e.accion,e.tipo,e.usuario_id,e.movimiento_id,
    concat_ws(' ',s.nombre,s.apellido_paterno,s.apellido_materno) AS nombre_completo,
    s.creado_en AS registro_creado_en,s.distrito_numero,s.seccion_electoral,s.revisado,
    i.invitador_nombre,coalesce(docs.cantidad,0)::int AS pdf_actuales,
    concat_ws(' ',u.nombre,u.apellido_paterno,u.apellido_materno) AS admin_nombre
   FROM eventos e JOIN inscripciones s ON s.id=e.inscripcion_id AND s.eliminado_en IS NULL
   JOIN invitaciones i ON i.id=s.invitacion_id
   LEFT JOIN usuarios u ON u.id=e.usuario_id
   LEFT JOIN LATERAL (SELECT count(*)::int AS cantidad FROM documentos_inscripcion d WHERE d.inscripcion_id=s.id) docs ON true
   ORDER BY e.fecha DESC,e.movimiento_id DESC,e.inscripcion_id DESC`,
   [parsed.data.desde,parsed.data.hasta]);
  const agrupados=new Map();
  for(const e of rows){
   let grupo=agrupados.get(e.inscripcion_id);
   if(!grupo){grupo={registro:e,cambios:0,tipos:new Set(),ultimo:e.fecha};agrupados.set(e.inscripcion_id,grupo);}
   grupo.cambios++;
   grupo.tipos.add(etiquetasModificacion[e.accion]);
  }
  const book=new ExcelJS.Workbook();book.creator='PROPUESTA COTS';
  const resumen=book.addWorksheet('Registros modificados',{views:[{state:'frozen',ySplit:1,xSplit:2}]});
  resumen.columns=[
   {header:'ID del registro',width:17},{header:'Nombre completo',width:38},{header:'Responsable',width:35},
   {header:'Distrito federal',width:18},{header:'Sección electoral',width:20},
   {header:'Fecha de registro',width:22},{header:'Última modificación en el rango',width:29},
   {header:'Movimientos en el rango',width:22},{header:'Tipos de cambio',width:65},
   {header:'PDF actuales',width:16},{header:'Revisión actual',width:20}
  ];
  for(const {registro:r,cambios,tipos,ultimo} of agrupados.values()){
   const row=resumen.addRow([r.inscripcion_id,r.nombre_completo,r.invitador_nombre,r.distrito_numero,
    r.seccion_electoral,new Date(r.registro_creado_en),new Date(ultimo),cambios,
    [...tipos].join('; '),r.pdf_actuales,r.revisado?'Revisado':'Pendiente']);
   row.getCell(5).numFmt='@';for(const col of [6,7])row.getCell(col).numFmt='dd/mm/yyyy hh:mm';
   row.getCell(9).alignment={wrapText:true,vertical:'top'};
  }
  const movimientos=book.addWorksheet('Movimientos',{views:[{state:'frozen',ySplit:1,xSplit:2}]});
  movimientos.columns=[
   {header:'ID del registro',width:17},{header:'Nombre completo',width:38},
   {header:'Fecha y hora',width:24},{header:'Cambio',width:49},{header:'Documento',width:35},
   {header:'Origen / actor',width:46},{header:'Responsable',width:35}
  ];
  for(const e of rows){
   const actor=e.usuario_id?e.admin_nombre||`Administrador #${e.usuario_id}`:
    e.accion==='PDF_HISTORICO'?'Origen no registrado':
    ['AGREGAR_DOCUMENTO','REEMPLAZAR_DOCUMENTO','REVOCAR_DOCUMENTO'].includes(e.accion)?'Administración':
    'Formulario público; identidad no verificada';
   const row=movimientos.addRow([e.inscripcion_id,e.nombre_completo,new Date(e.fecha),
    etiquetasModificacion[e.accion],nombresDocumentoModificacion[e.tipo]||'',actor,e.invitador_nombre]);
   row.getCell(3).numFmt='dd/mm/yyyy hh:mm';
  }
  for(const sheet of [resumen,movimientos]){
   sheet.getRow(1).height=32;
   sheet.getRow(1).eachCell(cell=>{cell.font={bold:true,color:{argb:'FFFFFFFF'}};
    cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF691C32'}};
    cell.alignment={vertical:'middle',wrapText:true};});
   sheet.autoFilter={from:'A1',to:`${sheet===resumen?'K':'G'}1`};
  }
  res.set({'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
   'Content-Disposition':'attachment; filename="reporte-modificaciones.xlsx"','Cache-Control':'private, no-store'});
  res.send(Buffer.from(await book.xlsx.writeBuffer()));
 }catch(e){next(e);}
});
router.get('/reportes/documentacion.xlsx',async(req,res,next)=>{
 try{
  const query=req.query||{},tabla=query.vista==='tabla';
  if(query.vista!==undefined&&!tabla)return res.status(400).json({error:'Vista de reporte inválida.'});
  const {documentos='',fecha_desde='',fecha_hasta='',buscar='',invitacion_id,tipo_documento='',estado_documento=''}=query;
  const params=[],filtros=[];
  if(tabla){
   const fechaValida=valor=>valor===''||(typeof valor==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(valor)&&!Number.isNaN(Date.parse(`${valor}T00:00:00Z`))&&new Date(`${valor}T00:00:00Z`).toISOString().slice(0,10)===valor);
   if(typeof documentos!=='string'||!/^[0-7]$/.test(documentos))return res.status(400).json({error:'Selecciona una cantidad de PDF entre 0 y 7.'});
   if(!fechaValida(fecha_desde)||!fechaValida(fecha_hasta)||(fecha_desde&&fecha_hasta&&fecha_desde>fecha_hasta))return res.status(400).json({error:'Rango de fechas inválido.'});
   if(typeof buscar!=='string'||buscar.length>100)return res.status(400).json({error:'Búsqueda inválida.'});
   if(invitacion_id!==undefined&&(typeof invitacion_id!=='string'||!/^\d+$/.test(invitacion_id)))return res.status(400).json({error:'Invitación inválida.'});
   if(typeof tipo_documento!=='string'||typeof estado_documento!=='string'||
    (tipo_documento!==''&&!TIPOS_DOCUMENTO.has(tipo_documento))||
    (tipo_documento===''&&estado_documento!=='')||
    (tipo_documento!==''&&!['faltante','adjunto'].includes(estado_documento)))
    return res.status(400).json({error:'Filtro de documento inválido.'});
   if(invitacion_id!==undefined){params.push(invitacion_id);filtros.push(`s.invitacion_id=$${params.length}`);}
   if(fecha_desde){params.push(fecha_desde);filtros.push(`s.creado_en >= ($${params.length}::date::timestamp AT TIME ZONE 'America/Mexico_City')`);}
   if(fecha_hasta){params.push(fecha_hasta);filtros.push(`s.creado_en < (($${params.length}::date + 1)::timestamp AT TIME ZONE 'America/Mexico_City')`);}
   const terminos=buscar.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().split(/\s+/).filter(Boolean);
   if(terminos.length){
    const texto=`translate(lower(concat_ws(' ',s.id::text,s.nombre,s.apellido_paterno,s.apellido_materno,s.curp,s.telefono,s.correo_electronico,s.seccion_electoral,s.referente_nombre,s.referente_apellido_paterno,s.referente_apellido_materno,i.invitador_nombre)), 'áéíóúüñ', 'aeiouun')`;
    params.push(terminos);filtros.push(`NOT EXISTS (SELECT 1 FROM unnest($${params.length}::text[]) AS tokens(termino) WHERE position(termino in ${texto})=0)`);
   }
   if(tipo_documento){
    params.push(tipo_documento);
    filtros.push(`${estado_documento==='faltante'?'NOT ':''}EXISTS (SELECT 1 FROM documentos_inscripcion filtro_doc WHERE filtro_doc.inscripcion_id=s.id AND filtro_doc.tipo=$${params.length})`);
   }
   params.push(Number(documentos));
  }
  const {rows}=await pool.query(`WITH historial AS (
    SELECT entidad_id,bool_or(accion='APROBAR_REVISION') AS aprobado_alguna_vez,
     array_agg(DISTINCT detalle->>'tipo') FILTER (WHERE accion='REVOCAR_DOCUMENTO' AND detalle ? 'tipo') AS pdf_revocados,
     array_agg(DISTINCT detalle->>'tipo') FILTER (WHERE accion IN ('REEMPLAZAR_DOCUMENTO','AGREGAR_DOCUMENTO') AND detalle ? 'tipo') AS pdf_intervenidos
    FROM auditoria WHERE entidad='inscripciones' AND accion IN ('APROBAR_REVISION','REVOCAR_DOCUMENTO','REEMPLAZAR_DOCUMENTO','AGREGAR_DOCUMENTO')
    GROUP BY entidad_id
   ), ultimas_revocaciones AS (
    SELECT DISTINCT ON (entidad_id,detalle->>'tipo') entidad_id,detalle->>'tipo' AS tipo,
     NULLIF(btrim(detalle->>'observacion'),'') AS observacion
    FROM auditoria
    WHERE entidad='inscripciones' AND accion='REVOCAR_DOCUMENTO' AND detalle ? 'tipo'
    ORDER BY entidad_id,detalle->>'tipo',creado_en DESC,id DESC
   ), motivos AS (
    SELECT entidad_id,jsonb_object_agg(tipo,COALESCE(observacion,'')) AS observaciones
    FROM ultimas_revocaciones GROUP BY entidad_id
   )
   SELECT s.id,concat_ws(' ',s.nombre,s.apellido_paterno,s.apellido_materno) AS nombre_completo,
   i.invitador_nombre,s.distrito_numero,s.seccion_electoral,s.creado_en,s.revisado,
   historial.aprobado_alguna_vez,historial.pdf_revocados,historial.pdf_intervenidos,motivos.observaciones,
   COALESCE(array_agg(doc.tipo::text) FILTER (WHERE doc.tipo IS NOT NULL),ARRAY[]::text[]) AS documentos
   FROM inscripciones s JOIN invitaciones i ON i.id=s.invitacion_id
   LEFT JOIN historial ON historial.entidad_id=s.id
   LEFT JOIN motivos ON motivos.entidad_id=s.id
   LEFT JOIN documentos_inscripcion doc ON doc.inscripcion_id=s.id
   WHERE s.eliminado_en IS NULL ${tabla?(filtros.length?`AND ${filtros.join(' AND ')}`:''):`AND s.version_captura IS NOT NULL
    AND (s.revisado=true OR COALESCE(historial.aprobado_alguna_vez,false)
     OR historial.pdf_revocados IS NOT NULL OR historial.pdf_intervenidos IS NOT NULL)`}
   GROUP BY s.id,i.invitador_nombre,historial.aprobado_alguna_vez,historial.pdf_revocados,historial.pdf_intervenidos,motivos.observaciones
   ${tabla?`HAVING count(doc.tipo)=$${params.length}::int`:''}
   ORDER BY s.distrito_numero,s.seccion_electoral,s.apellido_paterno,s.apellido_materno,s.nombre,s.id`,params);
  if(tabla&&!rows.length)return res.status(404).json({error:'No hay registros activos con esos filtros y esa cantidad de PDF.'});
  const book=new ExcelJS.Workbook();book.creator='PROPUESTA COTS';
  const detalle=book.addWorksheet('Estado de documentos',{views:[{state:'frozen',ySplit:1,xSplit:2}]});
  detalle.columns=[
   {header:'ID',width:12},{header:'Nombre completo',width:38},{header:'Responsable',width:35},
   {header:'Distrito federal',width:17},{header:'Sección electoral',width:20},
   {header:'Fecha de registro',width:22},{header:'Revisión',width:32},{header:'PDF cargados',width:16},
   ...DOCUMENTOS_REPORTE.map(([,nombre])=>({header:nombre,width:27})),
   {header:'PDF faltantes',width:18},{header:'Documentos faltantes',width:80},
   {header:'PDF revocados pendientes',width:55},{header:'PDF cargados o reemplazados por administración',width:55},
   {header:'Observaciones de revocación',width:90}
  ];
  const faltantesPorTipo=Object.fromEntries(DOCUMENTOS_REPORTE.map(([tipo])=>[tipo,0]));
  let completos=0,parciales=0,sinDocumentos=0,revisados=0,revocadosPendientes=0,soloIntervenidos=0,reemplazados=0;
  for(const registro of rows){
   const presentes=new Set(registro.documentos||[]);
   const faltantes=DOCUMENTOS_REPORTE.filter(([tipo])=>!presentes.has(tipo));
   const revocados=new Set(registro.pdf_revocados||[]);
   const observaciones=registro.observaciones||{};
   const sustituidos=new Set(registro.pdf_intervenidos||[]);
   const revocadosSinReponer=DOCUMENTOS_REPORTE.filter(([tipo])=>revocados.has(tipo)&&!presentes.has(tipo));
   for(const [tipo] of faltantes)faltantesPorTipo[tipo]++;
   if(presentes.size===7)completos++;else if(presentes.size)parciales++;else sinDocumentos++;
   if(registro.revisado)revisados++;
   if(revocadosSinReponer.length)revocadosPendientes++;
   if(!registro.revisado&&!registro.aprobado_alguna_vez)soloIntervenidos++;
   if(sustituidos.size)reemplazados++;
   const estado=registro.revisado?'Revisado y cerrado':registro.aprobado_alguna_vez
    ?revocadosSinReponer.length?'Reabierto · PDF revocado':'Reabierto · pendiente'
    :revocadosSinReponer.length?'En revisión · PDF revocado':sustituidos.size?'En revisión · PDF actualizado':'En revisión · pendiente';
   const row=detalle.addRow([
    registro.id,registro.nombre_completo,registro.invitador_nombre,registro.distrito_numero,
    registro.seccion_electoral,new Date(registro.creado_en),estado,presentes.size,
    ...DOCUMENTOS_REPORTE.map(([tipo])=>presentes.has(tipo)?'✓':'✕'),faltantes.length,
    faltantes.map(([,nombre])=>nombre).join(', '),
    revocadosSinReponer.map(([,nombre])=>nombre).join(', '),
    DOCUMENTOS_REPORTE.filter(([tipo])=>sustituidos.has(tipo)).map(([,nombre])=>nombre).join(', '),
    DOCUMENTOS_REPORTE.filter(([tipo])=>revocados.has(tipo)).map(([tipo,nombre])=>
     `${nombre} (${presentes.has(tipo)?'repuesto':'pendiente'}): ${observaciones[tipo]||'Sin observación registrada'}`).join('\n')
   ]);
   row.getCell(5).numFmt='@';row.getCell(6).numFmt='dd/mm/yyyy hh:mm';
   for(let col=9;col<=15;col++)row.getCell(col).font={bold:true,color:{argb:row.getCell(col).value==='✓'?'FF205638':'FF9C2333'}};
   if(faltantes.length)row.getCell(16).font={bold:true,color:{argb:'FF9C2333'}};
   if(revocadosSinReponer.length)row.getCell(18).font={bold:true,color:{argb:'FF9C2333'}};
   row.getCell(20).alignment={vertical:'top',wrapText:true};
  }
  const cabecera=detalle.getRow(1);cabecera.height=38;
  cabecera.eachCell(cell=>{cell.font={bold:true,color:{argb:'FFFFFFFF'}};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF691C32'}};cell.alignment={vertical:'middle',wrapText:true};});
  detalle.autoFilter={from:'A1',to:'T1'};
  const resumen=book.addWorksheet('Resumen');
  resumen.columns=[{header:'Indicador',width:42},{header:'Cantidad',width:20}];
  resumen.addRows([
   [tabla?'Registros activos con los filtros seleccionados':'Registros revisados o con PDF intervenido',rows.length],['Con los 7 PDF',completos],
   ['Con 1 a 6 PDF',parciales],['Sin PDF',sinDocumentos],['Revisados',revisados],
   ['En revisión por intervención, sin aprobación previa',soloIntervenidos],
   ['Con PDF revocado pendiente de reposición',revocadosPendientes],
   ['Con PDF cargado o reemplazado por administración',reemplazados],
   ...DOCUMENTOS_REPORTE.map(([tipo,nombre])=>[`Falta: ${nombre}`,faltantesPorTipo[tipo]]),
   ...(tabla?[['Cantidad de PDF seleccionada',Number(documentos)],['Fecha desde',fecha_desde||'Sin límite'],['Fecha hasta',fecha_hasta||'Sin límite'],['Búsqueda',buscar||'Sin filtro'],
    ['Documento',DOCUMENTOS_REPORTE.find(([tipo])=>tipo===tipo_documento)?.[1]||'Todos'],['Estado del documento',tipo_documento?estado_documento:'Sin filtro']]:[])
  ]);
  resumen.getRow(1).eachCell(cell=>{cell.font={bold:true,color:{argb:'FFFFFFFF'}};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF691C32'}};});
  res.set({'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
   'Content-Disposition':`attachment; filename="${tabla?`reporte-documentacion-${documentos}-pdf`:'reporte-documentacion'}.xlsx"`,'Cache-Control':'private, no-store'});
  res.send(Buffer.from(await book.xlsx.writeBuffer()));
 }catch(e){next(e);}
});
router.get('/reportes/inscripciones.xlsx',async(req,res,next)=>{
 try{
  const responsable=req.query.responsable;
  if(responsable!==undefined&&(typeof responsable!=='string'||!responsable.trim()||responsable.length>250))
   return res.status(400).json({error:'Responsable no válido'});
  const filtro=responsable?.trim()||null;
  const [summary,detail]=await Promise.all([
   pool.query(`SELECT min(btrim(i.invitador_nombre)) AS nombre,count(s.id)::int AS registros,
    count(s.id) FILTER (WHERE s.version_captura IS NULL)::int AS sin_identificador,
    count(s.id) FILTER (WHERE s.version_captura IS NOT NULL)::int AS con_identificador
    FROM invitaciones i LEFT JOIN inscripciones s ON s.invitacion_id=i.id AND s.eliminado_en IS NULL
    WHERE (i.eliminado_en IS NULL OR s.id IS NOT NULL)
      AND ($1::text IS NULL OR lower(btrim(i.invitador_nombre))=lower($1))
    GROUP BY lower(btrim(i.invitador_nombre)) ORDER BY nombre`,[filtro]),
   pool.query(`SELECT s.nombre,s.apellido_paterno,s.apellido_materno,
    s.curp,
    s.edad,s.telefono,s.correo_electronico,s.distrito_numero,d.cabecera,s.seccion_electoral,
    s.referente_nombre,s.referente_apellido_paterno,s.referente_apellido_materno,
    i.invitador_nombre,i.destinatario_nombre,s.creado_en,
    s.id,s.rfc,s.homoclave,s.version_captura
    FROM inscripciones s JOIN invitaciones i ON i.id=s.invitacion_id
    JOIN distritos_federales d ON d.numero=s.distrito_numero
    WHERE s.eliminado_en IS NULL AND ($1::text IS NULL OR lower(btrim(i.invitador_nombre))=lower($1))
    ORDER BY s.creado_en DESC`,[filtro])
  ]);
  if(filtro&&!summary.rows.length)return res.status(404).json({error:'Responsable no encontrado'});
  const book=new ExcelJS.Workbook();book.creator='PROPUESTA COTS';
  const resumen=book.addWorksheet('Resumen');
  resumen.columns=[{width:38},{width:20},{width:28},{width:28}];
  resumen.mergeCells('A1:D1');resumen.getCell('A1').value=filtro?`Inscripciones de ${summary.rows[0].nombre}`:'Reporte general de inscripciones';
  resumen.getCell('A1').font={bold:true,size:16,color:{argb:'FF6A1C32'}};
  resumen.getCell('A2').value='Total de registros';resumen.getCell('B2').value=detail.rows.length;
  resumen.addRow([]);resumen.addRow(['Responsable','Registros','Sin identificador de captura','Con identificador de captura']);
  for(const x of summary.rows)resumen.addRow([x.nombre,x.registros,x.sin_identificador,x.con_identificador]);
  const detalle=book.addWorksheet('Inscripciones',{views:[{state:'frozen',ySplit:1}]});
  detalle.columns=[
   ['Nombre(s)',24],['Apellido paterno',24],['Apellido materno',24],['CURP',22],
   ['Edad',10],['Teléfono',18],['Correo electrónico',34],['Distrito',12],['Cabecera',34],
   ['Sección',12],['Referente nombre(s)',24],['Referente apellido paterno',28],
   ['Referente apellido materno',28],['Responsable',30],['Equipo',30],['Fecha (UTC)',22],
   ['RFC sin homoclave',22],['Homoclave',14],['RFC completo',22],['Identificador de captura',26],['ID de registro',18]
  ].map(([header,width])=>({header,width}));
  for(const x of detail.rows)detalle.addRow([
   x.nombre,x.apellido_paterno,x.apellido_materno||'',x.curp||'',x.edad,x.telefono,
   x.correo_electronico,x.distrito_numero,x.cabecera,x.seccion_electoral,
   x.referente_nombre,x.referente_apellido_paterno,x.referente_apellido_materno||'',
   x.invitador_nombre,x.destinatario_nombre,new Date(x.creado_en),
   x.rfc||'',x.homoclave||'',x.rfc&&x.homoclave?x.rfc+x.homoclave:'',x.version_captura||'Sin identificador',x.id?String(x.id):''
  ]);
  detalle.getColumn(16).numFmt='dd/mm/yyyy hh:mm';
  detalle.autoFilter={from:'A1',to:'U1'};
  for(const sheet of [resumen,detalle]){
   const header=sheet.getRow(sheet===resumen?4:1);
   header.font={bold:true,color:{argb:'FFFFFFFF'}};
   header.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF6A1C32'}};
   header.alignment={vertical:'middle',wrapText:true};header.height=30;
  }
  res.set({'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
   'Content-Disposition':`attachment; filename="${filtro?'reporte-responsable':'reporte-general'}.xlsx"`,
   'Cache-Control':'no-store'});
  res.send(Buffer.from(await book.xlsx.writeBuffer()));
 }catch(e){next(e);}
});
const rangoFichasBase=z.object({desde:z.string().datetime({offset:true}).optional(),hasta:z.string().datetime({offset:true}).optional(),documentadas:z.literal('true').optional(),revisadas:z.literal('true').optional()}).strict();
const rangoValido=v=>Boolean(v.desde&&v.hasta&&(v.documentadas==='true'?new Date(v.desde)<new Date(v.hasta):new Date(v.desde)<=new Date(v.hasta))&&(!v.revisadas||v.documentadas==='true'));
const rangoFichas=rangoFichasBase.refine(rangoValido);
async function ultimoCorteDocumentos(revisadas=false){
 const {rows}=await pool.query(`SELECT detalle,creado_en FROM auditoria
  WHERE accion=${revisadas?'ANY(ARRAY[$1,$2])':'$1'} ORDER BY creado_en DESC,id DESC LIMIT 1`,
  revisadas?['REPORTE_FICHAS_REVISADAS_CORTE','REPORTE_FICHAS_REVISADAS_REINICIO']:['REPORTE_FICHAS_CORTE']);
 return rows[0]?.detalle?.reinicio?null:rows[0]||null;
}
async function validarCortePosterior(rango){
 if(rango.documentadas!=='true')return null;
 const ultimo=await ultimoCorteDocumentos(rango.revisadas==='true');
 if(ultimo?.detalle?.hasta&&new Date(rango.desde)<new Date(ultimo.detalle.hasta))
  return 'El inicio del corte debe ser igual o posterior al fin del último corte completado.';
 return null;
}
router.get('/reportes/fichas/ultimo-corte',async(req,res,next)=>{
 try{res.set('Cache-Control','private, no-store').json({ultimo:await ultimoCorteDocumentos(req.query?.revisadas==='true')});}
 catch(e){next(e);}
});
router.post('/reportes/fichas/reiniciar-corte-final',async(req,res,next)=>{
 if(!z.object({}).strict().safeParse(req.body).success)return res.status(400).json({error:'Solicitud no válida.'});
 try{
  const anterior=await ultimoCorteDocumentos(true);
  if(!anterior)return res.status(409).json({error:'No hay un corte final previo que reiniciar.'});
  await audit(pool,req.usuario.id,'REPORTE_FICHAS_REVISADAS_REINICIO','reportes',null,
   {reinicio:true,corte_anterior:anterior.detalle,creado_en_anterior:anterior.creado_en});
  res.set('Cache-Control','private, no-store').json({ok:true});
 }catch(e){next(e);}
});
async function consultarFichas(rango){
 const rows=[];
 let cursorFecha=null,cursorId=null;
 const documentadas=rango.documentadas==='true';
 const revisadas=rango.revisadas==='true';
 const origenDocumentos=documentadas?`JOIN (
   SELECT inscripcion_id FROM documentos_inscripcion
   GROUP BY inscripcion_id
   ${revisadas?'':`HAVING max(actualizado_en) >= $1::timestamptz AND max(actualizado_en) < $2::timestamptz`}
  ) primer_doc ON primer_doc.inscripcion_id=s.id`:'';
 const filtro=rango.hdo
  ?`AND s.version_captura IS NOT NULL
    AND ($3::bigint IS NULL OR s.id <= $3::bigint)
    AND ($1::timestamptz IS NULL OR (s.creado_en,s.id)<($1::timestamptz,$2::bigint))`
  :documentadas
  ?`AND s.version_captura IS NOT NULL
    ${revisadas?'AND s.revisado=true AND s.revisado_en >= $1::timestamptz AND s.revisado_en < $2::timestamptz':''}
    AND ($3::timestamptz IS NULL OR (s.creado_en,s.id)<($3::timestamptz,$4::bigint))`
  :`AND s.creado_en >= $1::timestamptz AND s.creado_en <= $2::timestamptz
    AND ($3::timestamptz IS NULL OR (s.creado_en,s.id)<($3::timestamptz,$4::bigint))`;
 while(true){
 const pagina=await pool.query(`SELECT s.id,s.nombre,s.apellido_paterno,s.apellido_materno,s.curp,s.rfc,s.homoclave,
  s.telefono,s.distrito_numero,s.seccion_electoral,s.creado_en,s.revisado_en,d.cabecera,
  f.nivel_estudios,f.estatus_estudios,f.cursos,f.sin_experiencia_laboral,f.foto_archivo,f.actualizado_en,
  (SELECT count(*)::int FROM documentos_inscripcion doc WHERE doc.inscripcion_id=s.id) AS documentos_count,
  (SELECT max(doc.actualizado_en) FROM documentos_inscripcion doc WHERE doc.inscripcion_id=s.id) AS documentos_actualizados_en,
  COALESCE((SELECT json_agg(json_build_object('puesto',e.puesto,'institucion',e.institucion,
   'periodo_inicio',e.periodo_inicio,'periodo_fin',e.periodo_fin) ORDER BY e.orden)
   FROM experiencias_laborales e WHERE e.inscripcion_id=s.id),'[]'::json) AS experiencias
  FROM inscripciones s ${origenDocumentos} JOIN fichas_curriculares f ON f.inscripcion_id=s.id
  JOIN distritos_federales d ON d.numero=s.distrito_numero
  WHERE s.eliminado_en IS NULL ${filtro}
  ORDER BY s.creado_en DESC,s.id DESC LIMIT 250`,rango.hdo?[cursorFecha,cursorId,rango.hasta_id??null]:[rango.desde,rango.hasta,cursorFecha,cursorId]);
 rows.push(...pagina.rows);
 if(pagina.rows.length<250)break;
 const ultimo=pagina.rows.at(-1);cursorFecha=ultimo.creado_en;cursorId=ultimo.id;
 }
 const reporte=documentadas&&!revisadas?{items:rows.map(normalizar),duplicates:[],groups:[]}:preparar(rows,{deduplicarNombre:Boolean(rango.hdo)});
 const datosFirma=rango.hdo?rows.map(({revisado_en,actualizado_en,documentos_count,documentos_actualizados_en,...r})=>r):rows;
 reporte.firma=crypto.createHash('sha256').update(JSON.stringify(datosFirma)).digest('hex');
 if(rango.hdo)reporte.hasta_id=rows.reduce((max,r)=>BigInt(r.id)>max?BigInt(r.id):max,0n).toString();
 return reporte;
}
async function estadoFotos(fichas){
 const conArchivo=fichas.filter(ficha=>Boolean(ficha.foto_archivo));
 let fotosNoDisponibles=0;
 for(let i=0;i<conArchivo.length;i+=25){
  const disponibles=await Promise.all(conArchivo.slice(i,i+25).map(fotoDisponible));
  fotosNoDisponibles+=disponibles.filter(disponible=>!disponible).length;
 }
 return {sin_foto:fichas.length-conArchivo.length,fotos_no_disponibles:fotosNoDisponibles};
}
const NOMBRES_DOCUMENTOS={ine_frente:'INE frontal',ine_reverso:'INE trasera',acta_nacimiento:'Acta de nacimiento',comprobante_domicilio:'Comprobante de domicilio',estado_cuenta:'Estado de cuenta',constancia_fiscal:'Constancia de situacion fiscal',curp_actualizada:'CURP actualizada'};
async function prepararDocumentos(fichas){
 const ids=fichas.map(f=>String(f.id));
 const {rows}=await pool.query(`SELECT inscripcion_id,tipo,archivo,bytes FROM documentos_inscripcion
  WHERE inscripcion_id=ANY($1::bigint[]) ORDER BY inscripcion_id,tipo`,[ids]);
 const base=directorioFotos();
 if(!base)throw Object.assign(new Error('El disco de documentos no está disponible en este servidor.'),{status:409});
 const porRegistro=new Map(ids.map(id=>[id,[]]));
 for(const doc of rows){
  if(!TIPOS_DOCUMENTO.has(doc.tipo)||!/^[0-9a-f-]{36}\.pdf$/.test(doc.archivo))
   throw Object.assign(new Error('Hay un documento con una referencia no válida. Revisa el registro antes de descargar.'),{status:409});
  const destino=path.join(base,'documentos',doc.archivo);
  const stat=await fs.stat(destino).catch(()=>null);
  if(!stat?.isFile()||stat.size!==doc.bytes)
   throw Object.assign(new Error(`Falta un documento del registro #${doc.inscripcion_id} en este servidor. Revisa el disco persistente.`),{status:409});
  porRegistro.get(String(doc.inscripcion_id))?.push({tipo:doc.tipo,destino});
 }
 for(const ficha of fichas){
  const docs=porRegistro.get(String(ficha.id))||[];
  if(!docs.length||docs.length>7||docs.length!==Number(ficha.documentos_count))
   throw Object.assign(new Error('Los documentos cambiaron desde la consulta. Vuelve a consultar antes de descargar.'),{status:409});
 }
 return porRegistro;
}
async function agregarZip(zip,res,ruta,contenido){
 await new Promise((resolve,reject)=>{
  const done=entry=>{if(entry.name!==ruta)return;cleanup();resolve();};
  const fail=error=>{cleanup();reject(error);};
  const closed=()=>{if(!res.writableEnded)fail(new Error('Descarga interrumpida'));};
  const cleanup=()=>{zip.off('entry',done);zip.off('error',fail);res.off('close',closed);};
  zip.on('entry',done);zip.once('error',fail);res.once('close',closed);
  zip.append(contenido,{name:ruta});
 });
}
async function libroHDO(fichas){
 // El formato cots_HDO.xlsx se reproduce aquí: los .xlsx de assests están
 // excluidos de Git y no existen en Render durante la descarga.
 const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Hoja1');
 sheet.columns=[
  {header:'Nombre',width:36.08203125},
  {header:'Distrito Federal ',width:13.08203125},
  {header:'Municipio (cabecera)',width:35},
  {header:'Sección    Electoral ',width:13.83203125},
  {header:'Teléfono',width:16.83203125}
 ];
 const encabezado=sheet.getRow(1);encabezado.height=36;
 for(let i=1;i<=5;i++){
  const cell=encabezado.getCell(i);
  cell.font={name:'Arial',family:2,size:14,bold:true,color:{argb:'FFFFFFFF'}};
  cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFC00000'}};
  cell.alignment={horizontal:'center',vertical:'middle',wrapText:i!==3&&i!==5};
  cell.border={top:{style:'thin'},bottom:{style:'thin'},left:{style:'thin'},right:{style:'thin'}};
 }
 for(const ficha of fichas){
  const row=sheet.addRow([ficha.nombre_completo,Number(ficha.distrito_numero),ficha.cabecera,
   String(ficha.seccion_electoral??''),String(ficha.telefono??'')]);
  row.getCell(4).numFmt='@';row.getCell(5).numFmt='@';
 }
 sheet.autoFilter={from:'A1',to:`E${Math.max(2,fichas.length+1)}`};
 sheet.views=[{state:'frozen',ySplit:1}];
 return Buffer.from(await book.xlsx.writeBuffer());
}
router.get('/reportes/hdo/previa',async(req,res,next)=>{
 try{
  const reporte=await consultarFichas({hdo:true}),fotos=await estadoFotos(reporte.items);
  res.set('Cache-Control','private, no-store').json({
   encontrados:reporte.items.length+reporte.duplicates.reduce((n,g)=>n+g.omitidos_ids.length,0),
   fichas:reporte.items.length,duplicados:reporte.duplicates,revision:reporte.groups,firma:reporte.firma,hasta_id:reporte.hasta_id,...fotos
  });
 }catch(e){next(e);}
});
router.post('/reportes/hdo/descargar',async(req,res,next)=>{
 const parsed=z.object({firma:z.string().regex(/^[0-9a-f]{64}$/),hasta_id:z.string().regex(/^\d+$/),
  decisiones:z.record(z.union([z.literal('todos'),z.string().regex(/^\d+$/)])).default({})}).strict().safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Consulta de nuevo el reporte HDO antes de descargar.'});
 try{
  const reporte=await consultarFichas({hdo:true,hasta_id:parsed.data.hasta_id});
  if(reporte.firma!==parsed.data.firma)return res.status(409).json({error:'Los registros cambiaron. Consulta el reporte otra vez.'});
  const fichas=resolver(reporte,parsed.data.decisiones);
  if(!fichas.length)return res.status(404).json({error:'No hay registros activos con identificador de captura.'});
  const fotos=await estadoFotos(fichas);
  if(fotos.fotos_no_disponibles)return res.status(409).json({error:`Faltan ${fotos.fotos_no_disponibles} fotografías registradas en este servidor. Genera el reporte donde está montado el disco.`});
  fichas.sort((a,b)=>Number(a.distrito_numero)-Number(b.distrito_numero)||
   String(a.seccion_electoral).localeCompare(String(b.seccion_electoral),'es',{numeric:true})||
   a.nombre_completo.localeCompare(b.nombre_completo,'es'));
  const layout=await libroHDO(fichas);
  const zip=new ZipArchive({zlib:{level:6}});
  zip.on('error',e=>res.destroy(e));
  res.on('close',()=>{if(!res.writableEnded)zip.abort();});
  res.set({'Content-Type':'application/zip','Content-Disposition':'attachment; filename="reporte-cots-hdo.zip"',
   'Cache-Control':'private, no-store','X-Fichas-Total':String(fichas.length)});
  zip.pipe(res);
  await agregarZip(zip,res,'cots_HDO.xlsx',layout);
  for(const ficha of fichas){
   const distrito=`Distrito_${String(ficha.distrito_numero).padStart(2,'0')}_${filename(ficha.cabecera)}`;
   const seccion=`Seccion_${filename(ficha.seccion_electoral||'Sin dato')}`;
   const ruta=`${distrito}/${seccion}/Ficha curricular - ${filename(ficha.nombre_completo)} - ${ficha.id}.pdf`;
   const pdf=await renderPDF(ficha,{incluirCargo:true});
   if(res.destroyed)break;
   await agregarZip(zip,res,ruta,pdf);
  }
  if(!res.destroyed)await zip.finalize();
 }catch(e){if(res.headersSent)res.destroy(e);else if(e.status===409)res.status(409).json({error:e.message});else next(e);}
});
router.get('/reportes/fichas/previa',async(req,res,next)=>{
 const parsed=rangoFichas.safeParse(req.query);
 if(!parsed.success)return res.status(400).json({error:'Indica un rango válido de fecha y hora.'});
 try{
  const conflicto=await validarCortePosterior(parsed.data);
  if(conflicto)return res.status(409).json({error:conflicto});
  const reporte=await consultarFichas(parsed.data);
  const fotos=await estadoFotos(reporte.items);
  res.set('Cache-Control','private, no-store').json({
   encontrados:reporte.items.length+reporte.duplicates.reduce((n,g)=>n+g.omitidos_ids.length,0),
   fichas:reporte.items.length,documentos:reporte.items.reduce((n,x)=>n+Number(x.documentos_count||0),0),duplicados:reporte.duplicates,revision:reporte.groups,firma:reporte.firma,
   ...fotos
  });
 }catch(e){next(e);}
});
router.post('/reportes/fichas/descargar',async(req,res,next)=>{
 const parsed=rangoFichasBase.extend({firma:z.string().regex(/^[0-9a-f]{64}$/),decisiones:z.record(z.union([z.literal('todos'),z.string().regex(/^\d+$/)])).default({})}).strict().refine(rangoValido).safeParse(req.body);
 if(!parsed.success)return res.status(400).json({error:'Rango o revisión de coincidencias inválidos.'});
 try{
  const conflicto=await validarCortePosterior(parsed.data);
  if(conflicto)return res.status(409).json({error:conflicto});
  const reporte=await consultarFichas(parsed.data);
  if(reporte.firma!==parsed.data.firma)return res.status(409).json({error:'Los registros cambiaron desde la consulta. Vuelve a consultar el rango antes de descargar.'});
  const fichas=resolver(reporte,parsed.data.decisiones);
  const documentadas=parsed.data.documentadas==='true';
  if(!fichas.length)return res.status(404).json({error:documentadas?'No hay registros con documentación PDF cargada.':'No hay fichas curriculares para este rango.'});
  const fotos=await estadoFotos(fichas);
  if(fotos.fotos_no_disponibles)return res.status(409).json({error:`Hay ${fotos.fotos_no_disponibles} fotografía(s) registradas cuyos archivos no están disponibles en este servidor. Genera el reporte donde está montado el disco de fotografías o restaura esos archivos.`});
  fichas.sort((a,b)=>Number(a.distrito_numero)-Number(b.distrito_numero)||String(a.seccion_electoral).localeCompare(String(b.seccion_electoral),'es',{numeric:true})||a.nombre_completo.localeCompare(b.nombre_completo,'es'));
  let documentos=null,layout=null;
  if(documentadas){
   documentos=await prepararDocumentos(fichas);
   const rows=await consultarDatosLayout(fichas.map(f=>String(f.id)));
   if(rows.length!==fichas.length)return res.status(409).json({error:'Los registros cambiaron desde la consulta. Vuelve a consultar.'});
   const orden=new Map(fichas.map((f,index)=>[String(f.id),index]));
   rows.sort((a,b)=>orden.get(String(a.id))-orden.get(String(b.id)));
   const book=crearLibroLayout(rows,{normalizar:true});
   agregarRevisionGrafias(book,fichas);
   layout=Buffer.from(await book.xlsx.writeBuffer());
  }
  const zip=new ZipArchive({zlib:{level:6}});
  zip.on('error',e=>res.destroy(e));
  res.on('close',()=>{if(!res.writableEnded)zip.abort();});
  if(documentadas)res.once('finish',()=>{
   pool.query(`INSERT INTO auditoria(usuario_id,accion,entidad,entidad_id,detalle)
    VALUES($1,$6,'reportes',NULL,
     jsonb_build_object('desde',$2::text,'hasta',$3::text,'registros',$4::int,'documentos',$5::int))`,
    [req.usuario?.id||null,parsed.data.desde,parsed.data.hasta,fichas.length,
     fichas.reduce((n,f)=>n+Number(f.documentos_count||0),0),
     parsed.data.revisadas==='true'?'REPORTE_FICHAS_REVISADAS_CORTE':'REPORTE_FICHAS_CORTE']).catch(error=>console.error('No se guardó el último corte:',error));
  });
  res.set({'Content-Type':'application/zip','Content-Disposition':`attachment; filename="${parsed.data.revisadas==='true'?'fichas-revisadas':'fichas-curriculares'}-${new Date().toISOString().slice(0,10)}.zip"`,'Cache-Control':'private, no-store','X-Fichas-Total':String(fichas.length)});
  zip.pipe(res);
  if(documentadas)await agregarZip(zip,res,'LayoutCotRefuerzo.xlsx',layout);
  for(const ficha of fichas){
   const distrito=`Distrito_${String(ficha.distrito_numero).padStart(2,'0')}_${filename(ficha.cabecera)}`;
   const seccion=`Seccion_${filename(ficha.seccion_electoral||'Sin dato')}`;
   const carpeta=`${distrito}/${seccion}/${filename(ficha.nombre_completo)} - ${ficha.id}`;
   const ruta=documentadas?`${carpeta}/Ficha curricular - ${filename(ficha.nombre_completo)}.pdf`:`${distrito}/${seccion}/Ficha curricular - ${filename(ficha.nombre_completo)} - ${ficha.id}.pdf`;
   const pdf=await renderPDF(ficha,{incluirCargo:documentadas});
   if(res.destroyed)break;
   await agregarZip(zip,res,ruta,pdf);
   if(documentadas)for(const doc of documentos.get(String(ficha.id))){
    const nombre=NOMBRES_DOCUMENTOS[doc.tipo];
    await agregarZip(zip,res,`${carpeta}/Documentos/${nombre}.pdf`,createReadStream(doc.destino));
   }
  }
  if(!res.destroyed)await zip.finalize();
 }catch(e){if(res.headersSent)res.destroy(e);else if(e.code==='BANK_DECRYPT')res.status(503).json({error:e.message});else if(e.status===409)res.status(409).json({error:e.message});else next(e);}
});
module.exports=router;
