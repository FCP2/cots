'use strict';
process.env.DATABASE_URL||='postgresql://test:test@localhost/test';
process.env.DATA_ENCRYPTION_KEY||=Buffer.alloc(32,0x5a).toString('hex');
process.env.NODE_ENV='development';
process.env.APP_URL='http://localhost:3000';
process.env.COOKIE_SECURE='true';
const test=require('node:test');
const assert=require('node:assert/strict');
const {pool}=require('../config/database');
const {hashToken}=require('../utils');
const router=require('../routes/confirmacion');
const handler=(method,path)=>router.stack.find(x=>x.route?.path===path&&x.route.methods[method]).route.stack.at(-1).handle;
function response(){const state={status:200,body:null,cookie:null};return {state,res:{status(n){state.status=n;return this;},set(){return this;},cookie(name,value,options){state.cookie={name,value,options};return this;},json(v){state.body=v;return this;}}};}

test('identificar usa código, sección y una coincidencia única sin insertar inscripciones',async()=>{
 const original=pool.query,queries=[];
 pool.query=async(sql,params)=>{
  queries.push({sql,params});
  if(sql.includes('FROM invitaciones'))return {rows:[{id:13}]};
  if(sql.includes('FROM inscripciones'))return {rows:[
   {id:50,nombre:'Ma. José',apellido_paterno:'García',apellido_materno:'López',seccion_electoral:'1234',curp:'SABK990101HMCBRR08'},
   {id:51,nombre:'Otro',apellido_paterno:'García',apellido_materno:'López',seccion_electoral:'1234',curp:null}]};
  return {rows:[]};
 };
 try{
  const out=response();let error;
  await handler('post','/identificar')({body:{codigo_invitacion:'abcd-1234-abcd-1234',nombre:'Ma. Jose',apellido_paterno:'Garcia',apellido_materno:'Lopez',seccion_electoral:'1234',curp:'SABK990101HMCBRR08'}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,200);assert.equal(out.state.cookie.name,'cots_confirm');
  assert.equal(out.state.cookie.options.secure,false,'la cookie debe funcionar en localhost HTTP');
  assert.deepEqual(queries[0].params,[hashToken('ABCD-1234-ABCD-1234')]);
  assert.deepEqual(queries[1].params,[13,'SABK990101HMCBRR08','1234']);
  assert.match(queries[1].sql,/version_captura IS NOT NULL/);
  assert.equal(queries[2].params[1],50);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO inscripciones')),false);
  pool.query=async(sql)=>sql.includes('FROM invitaciones')?{rows:[{id:13}]}:{rows:[{id:50,nombre:'Ma. José',apellido_paterno:'García',apellido_materno:'López',seccion_electoral:'1234'},{id:52,nombre:'Ma. José',apellido_paterno:'García',apellido_materno:'López',seccion_electoral:'1234'}]};
  const ambiguous=response();await handler('post','/identificar')({body:{codigo_invitacion:'ABCD-1234-ABCD-1234',nombre:'Ma. Jose',apellido_paterno:'Garcia',apellido_materno:'Lopez',seccion_electoral:'1234'}},ambiguous.res,e=>{error=e;});
  assert.ifError(error);assert.equal(ambiguous.state.status,409);
  assert.deepEqual(ambiguous.state.body.opciones.map(x=>x.id),['50','52']);
  const chosen=response();await handler('post','/identificar')({body:{codigo_invitacion:'ABCD-1234-ABCD-1234',nombre:'Ma. Jose',apellido_paterno:'Garcia',apellido_materno:'Lopez',seccion_electoral:'1234',inscripcion_id:'52'}},chosen.res,e=>{error=e;});
  assert.ifError(error);assert.equal(chosen.state.body.ok,true);assert.equal(chosen.state.cookie.name,'cots_confirm');
  const wrong=response();await handler('post','/identificar')({body:{codigo_invitacion:'ABCD-1234-ABCD-1234',nombre:'Ma. Jose',apellido_paterno:'Garcia',apellido_materno:'Lopez',seccion_electoral:'1234',inscripcion_id:'999'}},wrong.res,e=>{error=e;});
  assert.ifError(error);assert.equal(wrong.state.status,409);
 }finally{pool.query=original;}
});

test('el teléfono solo ya no identifica registros históricos sin identificador',async()=>{
 const original=pool.query,queries=[];
 pool.query=async(sql,params)=>{queries.push({sql,params});if(sql.includes('FROM invitaciones'))return {rows:[{id:13}]};if(sql.includes('FROM inscripciones'))return {rows:[{id:60,nombre:'Ana',apellido_paterno:'López',apellido_materno:'',seccion_electoral:null}]};return {rows:[]};};
 try{const out=response();let error;
  await handler('post','/identificar')({body:{codigo_invitacion:'ABCD-1234-ABCD-1234',nombre:'Ana',apellido_paterno:'López',apellido_materno:'',seccion_electoral:'',telefono:'5512345678'}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,400);
  assert.equal(queries.length,0);
 }finally{pool.query=original;}
});

test('ficha pública excluye cargo partidista y usa la inscripción de la sesión',async()=>{
 const original=pool.query,queries=[];
  pool.query=async(sql,params)=>{queries.push({sql,params});if(sql.includes('FROM inscripciones r'))return {rows:[{nombre:'Ana',nivel_estudios:'licenciatura',tiene_foto:false}]};return {rows:[]};};
 try{const out=response();let error;await handler('get','/ficha')({inscripcionId:50},out.res,e=>{error=e;});assert.ifError(error);
  assert.equal(out.state.body.registro.nombre,'Ana');assert.equal(JSON.stringify(out.state.body).includes('cargo_partido'),false);
  assert.match(queries[0].sql,/r\.curp/);
  assert.doesNotMatch(queries[0].sql,/a\.datos_bancarios_cifrados\s*[,\n]|cargo_partido|i\.invitador_nombre/);
  assert.equal(queries.every(q=>q.params[0]===50),true);
 }finally{pool.query=original;}
});

test('guardado de ficha no cambia inscripción ni campos reservados del partido',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});return sql.includes('SELECT revisado FROM inscripciones')?{rows:[{revisado:false}]}:{rows:[]};},release(){}});
 try{const out=response();let error;
  await handler('put','/ficha')({inscripcionId:50,body:{nivel_estudios:'licenciatura',otro_nivel:'',estatus_estudios:'titulado',cursos:'Diplomado',experiencias:[{puesto:'Analista',institucion:'Instituto',periodo_inicio:'2020-01',periodo_fin:'2022-06'}]}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);
  assert.equal(queries.some(q=>/INSERT INTO inscripciones|UPDATE inscripciones|cargo_partido|area_adscripcion|fecha_ingreso/.test(q.sql)),false);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO experiencias_laborales')),true);
 }finally{pool.connect=original;}
});

test('la ficha exige una experiencia o la declaración sin experiencia laboral',async()=>{
 const original=pool.connect,queries=[];let conexiones=0;
 pool.connect=async()=>{conexiones++;return {query:async(sql,params)=>{queries.push({sql,params});return sql.includes('SELECT revisado FROM inscripciones')?{rows:[{revisado:false}]}:{rows:[]};},release(){}};};
 const base={nivel_estudios:'licenciatura',otro_nivel:'',estatus_estudios:'concluido',cursos:'',experiencias:[]};
 try{
  const incompleta=response();let error;
  await handler('put','/ficha')({inscripcionId:50,body:{...base,sin_experiencia_laboral:false}},incompleta.res,e=>{error=e;});
  assert.ifError(error);assert.equal(incompleta.state.status,400);assert.equal(conexiones,0);
  const declarada=response();
  await handler('put','/ficha')({inscripcionId:50,body:{...base,sin_experiencia_laboral:true}},declarada.res,e=>{error=e;});
  assert.ifError(error);assert.equal(declarada.state.body.ok,true);
  const ficha=queries.find(q=>q.sql.includes('INSERT INTO fichas_curriculares'));
  assert.equal(ficha.params.at(-1),true);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO experiencias_laborales')),false);
 }finally{pool.connect=original;}
});

const nuevoBody={codigo_invitacion:'ABCD-1234-ABCD-1234',registro:{nombre:'Ma. José',apellido_paterno:'García',apellido_materno:'López',curp:'',edad:'34',telefono:'5512345678',correo_electronico:'persona@example.com',distrito_numero:'1',seccion_electoral:'1234',id_municipio:'106',referente_nombre:'Ana',referente_apellido_paterno:'Pérez',referente_apellido_materno:''},ficha:{nivel_estudios:'licenciatura',otro_nivel:'',estatus_estudios:'titulado',cursos:'Taller',sin_experiencia_laboral:false,experiencias:[{puesto:'Coordinadora',institucion:'Instituto',periodo_inicio:'2020-01',periodo_fin:null}]},refuerzo:{fecha_nacimiento:'1990-01-01',sexo:'Mujer',nacionalidad:'Mexicana',calle:'Reforma',numero_exterior:'12',numero_interior:'',colonia:'Centro',codigo_postal:'50000',municipio:'Toluca',estado:'México',clave_elector:'',anio_registro_ine:'',anio_vencimiento_ine:'',lugar_nacimiento:'Toluca',telefono_fijo:'',facebook:'',instagram:'',twitter:'',tiktok:'',banco:'Banco de prueba',clabe_interbancaria:'012345678901234567',cuenta_bancaria:'1234567890',sucursal_bancaria:'',entidad_ine:'México',titular:'Ma. José García López'}};
const activa={id:13,estado:'pendiente',vence_en:new Date('2030-01-01'),max_usos:null,usos:2,correo_autorizado:null,eliminado_en:null};

test('completar un registro identificado actualiza el mismo ID y conserva foto y cargo',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('FOR UPDATE OF s'))return {rows:[{id:50,datos_bancarios_cifrados:null}]};
  return {rows:[]};},release(){}});
 try{
  const out=response();let error;
  await handler('put','/completar')({inscripcionId:50,body:{registro:nuevoBody.registro,refuerzo:nuevoBody.refuerzo,ficha:nuevoBody.ficha}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO inscripciones')),false);
  assert.equal(queries.find(q=>q.sql.includes('UPDATE inscripciones')).params[0],50);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO datos_refuerzo_inscripcion')),true);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO fichas_curriculares')),true);
  assert.equal(queries.some(q=>/foto_archivo|cargo_partido|area_adscripcion/.test(q.sql)),false);
  assert.equal(queries.at(-1).sql,'COMMIT');
 }finally{pool.connect=original;}
});

test('al completar conserva los datos bancarios cifrados si no se vuelven a capturar',async()=>{
 const original=pool.connect,queries=[],cifrados='cifrado-anterior';
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('FOR UPDATE OF s'))return {rows:[{id:50,datos_bancarios_cifrados:cifrados}]};
  return {rows:[]};},release(){}});
 try{
  const refuerzo={...nuevoBody.refuerzo,banco:'',clabe_interbancaria:'',cuenta_bancaria:'',titular:''};
  const out=response();let error;
  await handler('put','/completar')({inscripcionId:50,body:{registro:nuevoBody.registro,refuerzo,ficha:nuevoBody.ficha}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);
  assert.equal(queries.find(q=>q.sql.includes('INSERT INTO datos_refuerzo_inscripcion')).params[21],cifrados);
  assert.equal(queries.at(-1).sql,'COMMIT');
 }finally{pool.connect=original;}
});

test('al completar exige los cuatro campos bancarios si se cambia alguno',async()=>{
 const original=pool.connect;let connected=false;
 pool.connect=async()=>{connected=true;throw Error('No se debe escribir');};
 try{
  const refuerzo={...nuevoBody.refuerzo,clabe_interbancaria:'',cuenta_bancaria:'',titular:''};
  const out=response();let error;
  await handler('put','/completar')({inscripcionId:50,body:{registro:nuevoBody.registro,refuerzo,ficha:nuevoBody.ficha}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,400);assert.equal(connected,false);
 }finally{pool.connect=original;}
});

test('sin datos bancarios previos, completar exige su captura',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('FOR UPDATE OF s'))return {rows:[{id:50,datos_bancarios_cifrados:null}]};
  return {rows:[]};},release(){}});
 try{
  const refuerzo={...nuevoBody.refuerzo,banco:'',clabe_interbancaria:'',cuenta_bancaria:'',titular:''};
  const out=response();let error;
  await handler('put','/completar')({inscripcionId:50,body:{registro:nuevoBody.registro,refuerzo,ficha:nuevoBody.ficha}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,400);
  assert.equal(queries.some(q=>q.sql.includes('UPDATE inscripciones')),false);
  assert.equal(queries.at(-1).sql,'ROLLBACK');
 }finally{pool.connect=original;}
});

test('la clave bancaria puede derivarse de la clave de invitaciones existente',()=>{
 const {cifrarDatosBancarios,descifrarDatosBancarios}=require('../utils/datos-bancarios');
 const previousBank=process.env.DATA_ENCRYPTION_KEY,previousInvitation=process.env.INVITATION_CODE_KEY;
 delete process.env.DATA_ENCRYPTION_KEY;process.env.INVITATION_CODE_KEY=Buffer.alloc(32,0x37).toString('hex');
 try{assert.equal(descifrarDatosBancarios(cifrarDatosBancarios(nuevoBody.refuerzo)).banco,'Banco de prueba');}
 finally{process.env.DATA_ENCRYPTION_KEY=previousBank;if(previousInvitation===undefined)delete process.env.INVITATION_CODE_KEY;else process.env.INVITATION_CODE_KEY=previousInvitation;}
});

test('documentos PDF rechaza archivos inválidos y guarda el archivo bajo la inscripción identificada',async()=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
 const oldDir=process.env.PHOTO_STORAGE_DIR,oldConnect=pool.connect;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-documentos-test-')),queries=[];
 process.env.PHOTO_STORAGE_DIR=dir;
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});return sql.includes('SELECT revisado FROM inscripciones')?{rows:[{revisado:false}]}:{rows:[]};},release(){}});
 try{
  const route=handler('put','/documentos/:tipo'),get=()=> 'application/pdf';
  const invalid=response();let error;
  await route({params:{tipo:'ine_frente'},body:Buffer.alloc(120),get},invalid.res,e=>{error=e;});
  assert.ifError(error);assert.equal(invalid.state.status,400);assert.equal(queries.length,0);
  const valid=response(),body=Buffer.from(`%PDF-1.4\n${' '.repeat(110)}\n%%EOF`);
  await route({params:{tipo:'ine_frente'},body,inscripcionId:50,get},valid.res,e=>{error=e;});
  assert.ifError(error);assert.equal(valid.state.body.ok,true);
  const inserted=queries.find(q=>q.sql.includes('INSERT INTO documentos_inscripcion'));
  assert.deepEqual(inserted.params.slice(0,2),[50,'ine_frente']);
  assert.deepEqual(await fs.readFile(path.join(dir,'documentos',inserted.params[2])),body);
 }finally{
  pool.connect=oldConnect;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('reemplazar un PDF actualiza el apuntador y borra el archivo anterior tras confirmar',async()=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
 const oldDir=process.env.PHOTO_STORAGE_DIR,oldConnect=pool.connect,oldQuery=pool.query;
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cots-pdf-reemplazo-'));
 const anterior='00000000-0000-4000-8000-000000000001.pdf',carpeta=path.join(dir,'documentos');
 process.env.PHOTO_STORAGE_DIR=dir;await fs.mkdir(carpeta);await fs.writeFile(path.join(carpeta,anterior),'PDF antiguo');
 const events=[];
 pool.connect=async()=>({query:async(sql,params)=>{
  if(sql==='COMMIT'){assert.equal((await fs.stat(path.join(carpeta,anterior))).isFile(),true);events.push('commit');}
  if(sql.includes('SELECT revisado FROM inscripciones'))return {rows:[{revisado:false}]};
  if(sql.includes('SELECT archivo FROM documentos_inscripcion'))return {rows:[{archivo:anterior}]};
  if(sql.includes('INSERT INTO documentos_inscripcion'))events.push(['apuntador',params[2]]);
  return {rows:[]};
 },release(){}});
 pool.query=async(sql,params)=>{events.push('verificar referencia');assert.deepEqual(params,[anterior]);return {rows:[]};};
 try{
  const body=Buffer.from(`%PDF-1.4\n${' '.repeat(110)}\n%%EOF`),out=response();let error;
  await handler('put','/documentos/:tipo')({params:{tipo:'ine_frente'},body,inscripcionId:50,get:()=> 'application/pdf'},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.ok,true);
  const nuevo=events.find(x=>Array.isArray(x)&&x[0]==='apuntador')[1];
  assert.notEqual(nuevo,anterior);assert.deepEqual(await fs.readFile(path.join(carpeta,nuevo)),body);
  await assert.rejects(fs.stat(path.join(carpeta,anterior)),{code:'ENOENT'});
  assert.deepEqual(events.filter(x=>typeof x==='string'),['commit','verificar referencia']);
 }finally{
  pool.connect=oldConnect;pool.query=oldQuery;
  if(oldDir===undefined)delete process.env.PHOTO_STORAGE_DIR;else process.env.PHOTO_STORAGE_DIR=oldDir;
  await fs.rm(dir,{recursive:true,force:true});
 }
});

test('refuerzo exige los campos obligatorios y cifra los datos bancarios por inscripción',async()=>{
 const {refuerzoSchema}=require('../validation/refuerzo-inscripcion');
 const {descifrarDatosBancarios}=require('../utils/datos-bancarios');
 for(const key of ['numero_exterior','banco','clabe_interbancaria','cuenta_bancaria','entidad_ine','titular']){
  assert.equal(refuerzoSchema.safeParse({...nuevoBody.refuerzo,[key]:''}).success,false,key);
 }
 for(const changes of [{clabe_interbancaria:'123'},{cuenta_bancaria:'123'},{codigo_postal:'1234'},{fecha_nacimiento:'2024-02-30'},{clave_elector:'123'}]){
  assert.equal(refuerzoSchema.safeParse({...nuevoBody.refuerzo,...changes}).success,false);
 }
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('SELECT * FROM invitaciones'))return {rows:[activa]};
  if(sql.includes('INSERT INTO inscripciones'))return {rows:[{id:904}]};
  return {rows:[]};},release(){}});
 try{
  const out=response();let error;
  await handler('post','/nuevo')({body:nuevoBody},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,201);
  const extra=queries.find(q=>q.sql.includes('INSERT INTO datos_refuerzo_inscripcion'));
  assert.equal(extra.params[0],904);
  assert.equal(extra.params[5],'12');
  assert.equal(extra.params[20],'México');
  assert.equal(extra.sql.includes('clabe_interbancaria'),false);
  assert.equal(JSON.stringify(queries).includes(nuevoBody.refuerzo.clabe_interbancaria),false);
  const bank=descifrarDatosBancarios(extra.params[21]);
  assert.equal(bank.clabe_interbancaria,nuevoBody.refuerzo.clabe_interbancaria);
  assert.equal(bank.cuenta_bancaria,nuevoBody.refuerzo.cuenta_bancaria);
  assert.equal(queries.at(-1).sql,'COMMIT');
 }finally{pool.connect=original;}
});

test('sin clave de cifrado el alta se detiene antes de escribir en la base',async()=>{
 const previous=process.env.DATA_ENCRYPTION_KEY,original=pool.connect;
 let connected=false;delete process.env.DATA_ENCRYPTION_KEY;
 pool.connect=async()=>{connected=true;throw Error('No se debe conectar');};
 try{
  const out=response();let error;
  await handler('post','/nuevo')({body:nuevoBody},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,503);assert.equal(connected,false);
 }finally{process.env.DATA_ENCRYPTION_KEY=previous;pool.connect=original;}
});

test('RFC y homoclave son opcionales y se normalizan sin convertirse en identificadores únicos',()=>{
 const {registroCurricularSchema}=require('../validation/captura-curricular');
 for(const campos of [{},{rfc:'',homoclave:''},{rfc:null,homoclave:null}]){
  const data=registroCurricularSchema.parse({...nuevoBody.registro,...campos});
  assert.equal(data.rfc,null);assert.equal(data.homoclave,null);
 }
 const solo=registroCurricularSchema.parse({...nuevoBody.registro,rfc:' gala900101 '});
 assert.equal(solo.rfc,'GALA900101');assert.equal(solo.homoclave,null);
 const completo=registroCurricularSchema.parse({...nuevoBody.registro,rfc:'gala900101',homoclave:'0a1'});
 assert.equal(completo.homoclave,'0A1');
 for(const campos of [{rfc:'123'},{rfc:'GALA901301'},{rfc:'GALA900101',homoclave:'A!'},{homoclave:'ABC'},{version_captura:'otra'}]){
  assert.equal(registroCurricularSchema.safeParse({...nuevoBody.registro,...campos}).success,false);
 }
});

test('alta curricular guarda RFC, homoclave y bandera automática en la inscripción nueva',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('SELECT * FROM invitaciones'))return {rows:[activa]};
  if(sql.includes('INSERT INTO inscripciones'))return {rows:[{id:903}]};
  return {rows:[]};},release(){}});
 try{
  const out=response();let error;
  await handler('post','/nuevo')({body:{...nuevoBody,registro:{...nuevoBody.registro,rfc:'gala900101',homoclave:'0a1'}}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,201);
  assert.deepEqual(queries.find(q=>q.sql.includes('INSERT INTO inscripciones')).params.slice(-3),['GALA900101','0A1','ficha_refuerzo_v1']);
  assert.equal(queries.some(q=>/UPDATE inscripciones/.test(q.sql)),false);
 }finally{pool.connect=original;}
});

test('el nombre del nuevo registro admite apóstrofes y rechaza números',async()=>{
 const {datosInscripcionSchema}=require('../validation/inscripcion');
 const {id_municipio,...base}=nuevoBody.registro;
 const registro={...base,nombre:"Ma. D’Ávila",apellido_paterno:"O'García",apellido_materno:'De la Cruz'};
 assert.equal(datosInscripcionSchema.safeParse(registro).success,true);
 for(const campo of ['nombre','apellido_paterno','apellido_materno']){
  assert.equal(datosInscripcionSchema.safeParse({...registro,[campo]:'Ana2'}).success,false);
 }
});

test('nuevo registro exige cuatro dígitos numéricos en sección electoral',async()=>{
 const original=pool.connect;
 pool.connect=async()=>{throw Error('La validación debe ocurrir antes de acceder a la base de datos');};
 try{
  for(const seccion_electoral of ['123','12A4']){
   const out=response();let error;
   await handler('post','/nuevo')({body:{...nuevoBody,registro:{...nuevoBody.registro,seccion_electoral}}},out.res,e=>{error=e;});
   assert.ifError(error);
   assert.equal(out.state.status,400);
  }
 }finally{pool.connect=original;}
});

test('edad exige exactamente dos dígitos numéricos',()=>{
 const {datosInscripcionSchema}=require('../validation/inscripcion');
 const {id_municipio,...base}=nuevoBody.registro;
 assert.equal(datosInscripcionSchema.safeParse({...base,edad:'34'}).success,true);
 for(const edad of ['9','100','3a','34.5']){
  assert.equal(datosInscripcionSchema.safeParse({...base,edad}).success,false);
 }
});

test('el alta curricular exige un municipio válido y conserva su ID en la inscripción',()=>{
 const {registroCurricularSchema}=require('../validation/captura-curricular');
 assert.equal(registroCurricularSchema.safeParse(nuevoBody.registro).success,true);
 for(const id_municipio of ['',0,126,'abc'])assert.equal(registroCurricularSchema.safeParse({...nuevoBody.registro,id_municipio}).success,false);
});

test('código incompleto se rechaza antes de consultar y un código desconocido no habilita el formulario',async()=>{
 const original=pool.query;let consultas=0;
 pool.query=async()=>{consultas++;return {rows:[]};};
 try{
  for(const codigo_invitacion of ['','ABCD-1234-ABCD-123','ABCD-1234-ABCD-123Z']){
   const out=response();let error;
   await handler('post','/codigo')({body:{codigo_invitacion}},out.res,e=>{error=e;});
   assert.ifError(error);assert.equal(out.state.status,400);
  }
  assert.equal(consultas,0);
  const out=response();let error;
  await handler('post','/codigo')({body:{codigo_invitacion:nuevoBody.codigo_invitacion}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,403);assert.equal(consultas,1);
 }finally{pool.query=original;}
});

test('la subida de fotografía rechaza contenido vacío, tipo incorrecto y archivos mayores de 2 MB',async()=>{
 const original=pool.connect;
 pool.connect=async()=>{throw Error('No debe guardar una fotografía inválida');};
 const png=Buffer.alloc(100);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);
 const grande=Buffer.alloc(2*1024*1024+1);png.copy(grande);
 try{
  for(const [body,mime] of [[Buffer.alloc(0),'image/png'],[Buffer.alloc(100),'image/png'],[png,'image/jpeg'],[grande,'image/png']]){
   const out=response();let error;
   await handler('put','/foto')({inscripcionId:50,body,get:()=>mime},out.res,e=>{error=e;});
   assert.ifError(error);assert.equal(out.state.status,400);
  }
 }finally{pool.connect=original;}
});

test('el código vencido permite completar fichas, pero no ofrece registro nuevo',async()=>{
 const original=pool.query;
 pool.query=async()=>({rows:[{...activa,invitador_nombre:'Ana',destinatario_nombre:'Equipo',vence_en:new Date('2020-01-01')} ]});
 try{const out=response();let error;await handler('post','/codigo')({body:{codigo_invitacion:nuevoBody.codigo_invitacion}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.permite_nuevo,false);assert.equal(out.state.body.responsable,'Ana');
 }finally{pool.query=original;}
});

test('un código vigente habilita el registro nuevo en el paso de identificación',async()=>{
 const original=pool.query;
 pool.query=async()=>({rows:[{...activa,invitador_nombre:'Ana',destinatario_nombre:'Equipo'}]});
 try{const out=response();let error;await handler('post','/codigo')({body:{codigo_invitacion:nuevoBody.codigo_invitacion}},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.body.permite_nuevo,true);
 }finally{pool.query=original;}
});

test('nuevo registro y ficha se guardan juntos y abren sesión para la fotografía',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('SELECT * FROM invitaciones'))return {rows:[activa]};
  if(sql.includes('FROM inscripciones')&&sql.includes('telefono=$3'))return {rows:[]};
  if(sql.includes('INSERT INTO inscripciones'))return {rows:[{id:900}]};
  return {rows:[]};},release(){}});
 try{const out=response();let error;await handler('post','/nuevo')({body:nuevoBody},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,201);assert.equal(out.state.cookie.name,'cots_confirm');
  assert.equal(queries.filter(q=>q.sql.includes('INSERT INTO inscripciones')).length,1);
  const alta=queries.find(q=>q.sql.includes('INSERT INTO inscripciones'));
  assert.deepEqual(alta.params.slice(-3),[null,null,'ficha_refuerzo_v1']);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO fichas_curriculares')),true);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO experiencias_laborales')),true);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO sesiones_confirmacion')),true);
  assert.equal(queries.at(-1).sql,'COMMIT');
 }finally{pool.connect=original;}
});

test('nuevo registro rechaza un código vencido',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('SELECT * FROM invitaciones'))return {rows:[{...activa,vence_en:new Date('2020-01-01')}]};
  return {rows:[]};},release(){}});
 try{
  const out=response();let error;await handler('post','/nuevo')({body:nuevoBody},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,403);
  assert.equal(queries.some(q=>q.sql.includes('INSERT INTO inscripciones')),false);
  assert.equal(queries.at(-1).sql,'ROLLBACK');
 }finally{pool.connect=original;}
});

test('nuevo registro permite repetir los mismos datos para el mismo código',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql,params)=>{queries.push({sql,params});
  if(sql.includes('SELECT * FROM invitaciones'))return {rows:[activa]};
  if(sql.includes('INSERT INTO inscripciones'))return {rows:[{id:902}]};
  return {rows:[]};},release(){}});
 try{
  const out=response();let error;await handler('post','/nuevo')({body:nuevoBody},out.res,e=>{error=e;});
  assert.ifError(error);assert.equal(out.state.status,201);
  assert.equal(queries.filter(q=>q.sql.includes('INSERT INTO inscripciones')).length,1);
  assert.equal(queries.some(q=>q.sql.includes('FROM inscripciones')&&q.sql.includes('telefono=$3')),false);
  assert.equal(queries.at(-1).sql,'COMMIT');
 }finally{pool.connect=original;}
});

test('si falla la ficha se revierte también la inscripción nueva',async()=>{
 const original=pool.connect,queries=[];
 pool.connect=async()=>({query:async(sql)=>{queries.push(sql);
  if(sql.includes('SELECT * FROM invitaciones'))return {rows:[activa]};
  if(sql.includes('FROM inscripciones')&&sql.includes('telefono=$3'))return {rows:[]};
  if(sql.includes('INSERT INTO inscripciones'))return {rows:[{id:901}]};
  if(sql.includes('INSERT INTO fichas_curriculares'))throw Error('fallo simulado');
  return {rows:[]};},release(){}});
 try{const out=response();let error;await handler('post','/nuevo')({body:nuevoBody},out.res,e=>{error=e;});
  assert.equal(error?.message,'fallo simulado');assert.equal(queries.at(-1),'ROLLBACK');assert.equal(queries.includes('COMMIT'),false);
 }finally{pool.connect=original;}
});
