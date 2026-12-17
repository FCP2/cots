'use strict';
const $=id=>document.getElementById(id);
const tokenInvitacion=new URLSearchParams(location.search).get('invite');
const esConfirmacion=new URLSearchParams(location.search).get('confirmar')==='registro';
const esUrlPublicaFija=tokenInvitacion==='registro';
let pendiente=null,enviando=false,revisando=false,entrando=false,entrandoResponsable=false,generandoInvitacion=false;
let sesionActiva=null,saliendo=false,cargandoResponsable=false,fichaAdminCargando=false,documentosAdminCargando=false,paginaResponsable=1,totalPaginasResponsable=1;
let inscripciones=[],ordenInscritos={col:'creado_en',dir:'desc'},filtroInscritos={id:null,etiqueta:''};
let paginaInscritos=1,totalPaginasInscritos=1,totalInscritos=0,solicitudInscritos=0;
let temporizadorBusquedaInscritos=null;
let responsables=[];
const pestanaRevision=crypto.randomUUID();
let adminActualId=null,registroEnRevision=null,presencias=[],consultaPresenciaEnCurso=false;
let sondeoPresencia=null,latidoPresencia=null,colaPresencia=Promise.resolve();
function view(id,show){$(id).classList.toggle('hidden',!show);}
function limitarVisibles(contenedor,elementos,limite){
 const mostrarScroll=elementos.length>limite&&contenedor.getClientRects().length>0;
 contenedor.classList.toggle('is-scrollable',mostrarScroll);
 contenedor.style.maxHeight='';
 if(mostrarScroll){
  const alto=elementos[limite-1].getBoundingClientRect().bottom-contenedor.getBoundingClientRect().top+contenedor.scrollTop;
  contenedor.style.maxHeight=`${Math.ceil(alto)}px`;
 }
}
function ajustarPaneles(){
 limitarVisibles($('contenedorInvitaciones'),$('tablaInvitaciones').rows,7);
 limitarVisibles($('metricasResponsables'),$('metricasResponsables').children,6);
 limitarVisibles($('contenedorRegistrosResponsable'),$('tablaResponsable').rows,15);
}
function aviso(text,error=false){let el=$('mensaje');el.textContent=text;el.className=`mb-4 rounded-lg p-3 ${error?'bg-red-100 text-red-900':'bg-emerald-100 text-emerald-900'}`;el.scrollIntoView({block:'nearest'});}
function botonCargando(button,loading,text='Cargando...'){
 if(!button)return;
 if(loading){
  if(button.dataset.textoOriginal===undefined)button.dataset.textoOriginal=button.textContent;
  button.disabled=true;button.classList.add('btn-loading');button.setAttribute('aria-busy','true');
  const spinner=document.createElement('span');spinner.className='loader';spinner.setAttribute('aria-hidden','true');
  const label=document.createElement('span');label.textContent=text;button.replaceChildren(spinner,label);
 }else{
  button.disabled=false;button.classList.remove('btn-loading');button.removeAttribute('aria-busy');button.textContent=button.dataset.textoOriginal||text;delete button.dataset.textoOriginal;
 }
}
function actualizarExportacionDocumentosFiltrada(){
 const button=$('exportarDocumentacionFiltrada'),cantidad=$('inscritosDocumentos').value;
 button.disabled=cantidad===''||button.classList.contains('btn-loading');
 const descripcion=cantidad===''?'Selecciona una cantidad de PDF para descargar el Excel':`Descargar reporte de registros con ${cantidad} PDF`;
 button.setAttribute('aria-label',descripcion);button.title=descripcion;
}
function actualizarEstadoDocumento(){
 const estado=$('inscritosEstadoDocumento');
 estado.disabled=!$('inscritosTipoDocumento').value;
 if(estado.disabled)estado.value='faltante';
}
function reiniciarFiltrosInscritos(){
 $('buscarInscritosForm').reset();$('inscritosFechaHasta').setCustomValidity('');
 actualizarEstadoDocumento();
 actualizarExportacionDocumentosFiltrada();
}
function validarFiltrosInscritos(){
 const hasta=$('inscritosFechaHasta'),desde=$('inscritosFechaDesde').value;
 hasta.setCustomValidity(desde&&hasta.value&&desde>hasta.value?'La fecha final debe ser igual o posterior a la inicial.':'');
 return $('buscarInscritosForm').reportValidity();
}
async function api(path,opts={}){
 let res;
 try{res=await fetch(path,{credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},...opts});}
 catch{throw Error('No fue posible conectar con el servidor. Revisa la conexión e inténtalo de nuevo.');}
 if(!res.headers.get('content-type')?.includes('application/json'))throw Error('El servidor devolvió una página en lugar de datos. Verifica que la aplicación esté en ejecución y actualiza la página.');
 let j;
 try{j=await res.json();}catch{throw Error('La respuesta del servidor llegó incompleta. Inténtalo de nuevo.');}
 if(!res.ok)throw Error(j?.error||'Error de conexión');return j;
}
function colorRevisor(id){return `hsl(${(Number(id)*137.508)%360} 55% 34%)`;}
function inicialesRevisor(nombre){return nombre.trim().split(/\s+/).slice(0,2).map(p=>p[0]?.toLocaleUpperCase('es-MX')).join('')||'AD';}
function marcarPresencia(metodo,inscripcionId){
 const body=metodo==='PUT'?{pestana_id:pestanaRevision,inscripcion_id:inscripcionId}:{pestana_id:pestanaRevision};
 colaPresencia=colaPresencia.catch(()=>{}).then(()=>api('/api/admin/revision-presencia',
  {method:metodo,body:JSON.stringify(body)})).catch(()=>{});
 return colaPresencia;
}
function iniciarRevisionEnVivo(id){
 registroEnRevision=String(id);
 if(document.visibilityState==='visible')marcarPresencia('PUT',registroEnRevision).then(consultarPresencia);
}
function terminarRevisionEnVivo(id){
 if(id&&String(id)!==registroEnRevision)return Promise.resolve();
 registroEnRevision=null;
 return marcarPresencia('DELETE').then(consultarPresencia);
}
function insigniaRevisor(persona){
 const marca=document.createElement('span');marca.className='marca-revisor';
 marca.style.setProperty('--marca-color',colorRevisor(persona.usuario_id));
 marca.title=`${persona.admin_nombre} · registro ${persona.inscripcion_id}`;
 marca.setAttribute('aria-label',`Revisando: ${persona.admin_nombre}`);
 const iniciales=document.createElement('span');iniciales.className='marca-revisor-iniciales';
 iniciales.textContent=inicialesRevisor(persona.admin_nombre);
  const nombre=document.createElement('span');nombre.textContent=persona.admin_nombre+(String(persona.usuario_id)===adminActualId?' · tú':'');
 marca.append(iniciales,nombre);return marca;
}
function renderPresencia(){
 const vistas=[],vistos=new Set();
 for(const persona of presencias){
  const clave=`${persona.usuario_id}:${persona.inscripcion_id}`;
  if(vistos.has(clave))continue;vistos.add(clave);vistas.push(persona);
 }
 const leyenda=$('revisionPresenciaLeyenda');leyenda.replaceChildren();
 if(!vistas.length){const texto=document.createElement('span');texto.className='text-xs text-slate-600';texto.textContent='Nadie tiene una ficha abierta en este momento.';leyenda.append(texto);}
 for(const persona of vistas){
  const item=document.createElement('div');item.className='revision-presencia-item';
  const marca=insigniaRevisor(persona);
  const registro=document.createElement('small');registro.textContent=`#${persona.inscripcion_id} · ${persona.registro_nombre}`;
  item.append(marca,registro);leyenda.append(item);
 }
 document.querySelectorAll('[data-presencia-registro]').forEach(contenedor=>{
  contenedor.replaceChildren();
  for(const persona of vistas.filter(p=>String(p.inscripcion_id)===contenedor.dataset.presenciaRegistro))
   contenedor.append(insigniaRevisor(persona));
 });
}
async function consultarPresencia(){
 if(sesionActiva!=='admin'||document.visibilityState!=='visible'||consultaPresenciaEnCurso)return;
 consultaPresenciaEnCurso=true;
 try{const data=await api('/api/admin/revision-presencia');presencias=data.personas||[];renderPresencia();}
 catch{$('revisionPresenciaLeyenda').textContent='No se pudo actualizar la presencia de revisión.';}
 finally{consultaPresenciaEnCurso=false;}
}
function activarPresenciaAdmin(id){
 adminActualId=String(id);
 if(sondeoPresencia)return;
 consultarPresencia();
 sondeoPresencia=setInterval(consultarPresencia,3500);
 latidoPresencia=setInterval(()=>{if(registroEnRevision&&document.visibilityState==='visible')marcarPresencia('PUT',registroEnRevision);},12000);
}
async function detenerPresenciaAdmin(){
 clearInterval(sondeoPresencia);clearInterval(latidoPresencia);sondeoPresencia=null;latidoPresencia=null;
 await terminarRevisionEnVivo();adminActualId=null;presencias=[];
}
document.addEventListener('visibilitychange',()=>{
 if(sesionActiva!=='admin')return;
 if(document.visibilityState==='hidden'){if(registroEnRevision)marcarPresencia('DELETE');}
 else{if(registroEnRevision)marcarPresencia('PUT',registroEnRevision);consultarPresencia();}
});
window.addEventListener('pagehide',()=>{
 if(sesionActiva==='admin'&&registroEnRevision)
  fetch('/api/admin/revision-presencia',{method:'DELETE',credentials:'same-origin',keepalive:true,
   headers:{'Content-Type':'application/json'},body:JSON.stringify({pestana_id:pestanaRevision})}).catch(()=>{});
});
function obj(form){return Object.fromEntries(new FormData(form).entries());}
function celda(row,text){const e=document.createElement('td');e.className='p-2 border-b border-slate-100';e.textContent=text==null?'':String(text);row.append(e);return e;}
function boton(text,callback){const b=document.createElement('button');b.type='button';b.className='font-bold text-guinda underline mx-1';b.textContent=text;b.addEventListener('click',callback);return b;}
function botonAccion(text,clase,callback){
 const clases={view:'invitation-action-view',edit:'invitation-action-edit',revoke:'invitation-action-revoke',delete:'invitation-action-delete'};
 const b=boton(text,callback);b.className=clases[clase];return b;
}
const estiloDialogo={width:'32rem',buttonsStyling:false,showCancelButton:true,cancelButtonText:'Cancelar',
 customClass:{popup:'cots-dialog',confirmButton:'cots-dialog-confirm',cancelButton:'cots-dialog-cancel'},
 allowOutsideClick:()=>!Swal.isLoading(),allowEscapeKey:()=>!Swal.isLoading()};
function fechaVencimiento(valor){
 if(!valor)return '';
 const partes=Object.fromEntries(new Intl.DateTimeFormat('es-MX',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(valor)).map(p=>[p.type,p.value]));
 return `${partes.year}-${partes.month}-${partes.day}`;
}
async function editarResponsable(inv){
 const fechaInicial=fechaVencimiento(inv.vence_en);
 const result=await Swal.fire({...estiloDialogo,title:'Editar invitación',
  html:'<span class="cots-dialog-eyebrow">Solo este código</span><p>Actualiza el responsable o la fecha de vencimiento de la invitación seleccionada.</p><div class="cots-dialog-fields"><label for="editarResponsableNombre">Nombre del responsable</label><input id="editarResponsableNombre" class="cots-dialog-field" type="text" required minlength="3" maxlength="250" autocomplete="off"><label for="editarVencimiento">Fecha de vencimiento</label><input id="editarVencimiento" class="cots-dialog-field" type="date"><small>El código estará vigente durante todo el día seleccionado (hora de Ciudad de México). Si esta invitación no tiene vencimiento, puedes dejar la fecha vacía.</small></div>',
  didOpen:()=>{document.getElementById('editarResponsableNombre').value=inv.invitador_nombre;document.getElementById('editarVencimiento').value=fechaInicial;},
  confirmButtonText:'Guardar cambios',showLoaderOnConfirm:true,
  preConfirm:async()=>{
   const nombre=document.getElementById('editarResponsableNombre').value.trim();
   const fecha=document.getElementById('editarVencimiento');
   if(nombre.length<3){Swal.showValidationMessage('Escribe al menos 3 caracteres.');return false;}
   if(!fecha.checkValidity()||(fechaInicial&&!fecha.value)){Swal.showValidationMessage('Selecciona una fecha de vencimiento válida.');fecha.focus();return false;}
   if(nombre===inv.invitador_nombre&&fecha.value===fechaInicial)return {ok:true,sinCambios:true};
   const cambios={invitador_nombre:nombre};if(fecha.value!==fechaInicial)cambios.vence_fecha=fecha.value;
   try{return await api(`/api/admin/invitaciones/${inv.id}`,{method:'PATCH',body:JSON.stringify(cambios)});}
   catch(e){Swal.showValidationMessage(e.message);return false;}
  }});
 if(result.isConfirmed){await cargarAdmin();aviso(result.value?.sinCambios?'No hubo cambios en la invitación.':'Invitación actualizada.');}
}
async function eliminarInvitacion(inv){
 const result=await Swal.fire({...estiloDialogo,title:'Eliminar invitación',
  html:`<span class="cots-dialog-eyebrow">Solo este código</span>
   <p>Se revocará la invitación de <strong id="dialogoResponsable" class="cots-dialog-name"></strong>.</p>
   <fieldset class="cots-dialog-options" aria-label="Destino de los registros">
    <label class="cots-dialog-option"><input type="radio" name="destinoRegistros" value="conservar" checked>
     <span><strong>Conservar sus registros</strong><small>Seguirán en las inscripciones y reportes.</small></span></label>
    <label class="cots-dialog-option"><input type="radio" name="destinoRegistros" value="eliminar">
     <span><strong>Eliminar también sus registros</strong><small id="dialogoConteo"></small></span></label>
   </fieldset><p class="cots-dialog-warning">La eliminación de registros es permanente. Los otros códigos del responsable no se afectarán.</p>`,
  didOpen:()=>{document.getElementById('dialogoResponsable').textContent=inv.invitador_nombre;
   document.getElementById('dialogoConteo').textContent=`Se borrarán ${inv.total_inscritos} inscripción(es) de este código de la base de datos.`;},
  confirmButtonText:'Eliminar invitación',showLoaderOnConfirm:true,
  customClass:{...estiloDialogo.customClass,confirmButton:'cots-dialog-danger'},
  preConfirm:async()=>{
   const eliminar_registros=document.querySelector('input[name="destinoRegistros"]:checked')?.value==='eliminar';
   try{return {...await api(`/api/admin/invitaciones/${inv.id}`,{method:'DELETE',body:JSON.stringify({eliminar_registros})}),eliminar_registros};}
   catch(e){Swal.showValidationMessage(e.message);return false;}
  }});
 if(result.isConfirmed){await cargarAdmin();
  aviso(result.value.eliminar_registros?`Invitación eliminada. Se borraron ${result.value.registros_eliminados} registro(s).`:'Invitación eliminada. Sus registros se conservaron.');}
}
async function eliminarInscripcion(registro){
 const result=await Swal.fire({...estiloDialogo,title:'Eliminar inscripción',
  html:'<span class="cots-dialog-eyebrow">Inscripción seleccionada</span><strong id="dialogoInscripcionNombre" class="cots-dialog-name"></strong><p class="cots-dialog-warning">Este registro dejará de aparecer en los paneles, conteos y reportes. Los demás registros y el código de invitación se conservarán.</p>',
  didOpen:()=>{$('dialogoInscripcionNombre').textContent=nombre(registro);},
  confirmButtonText:'Eliminar inscripción',showLoaderOnConfirm:true,
  customClass:{...estiloDialogo.customClass,confirmButton:'cots-dialog-danger'},
  preConfirm:async()=>{
   try{return await api(`/api/admin/inscripciones/${registro.id}`,{method:'DELETE'});}
   catch(e){Swal.showValidationMessage(e.message);return false;}
  }});
 if(result.isConfirmed){await cargarAdmin(filtroInscritos,paginaInscritos);aviso('Inscripción eliminada del seguimiento y los reportes.');}
}
function nombre(p,prefix=''){return [p[prefix+'nombre'],p[prefix+'apellido_paterno'],p[prefix+'apellido_materno']].filter(Boolean).join(' ');}
for(const campo of ['nombre','apellido_paterno','apellido_materno']){
 $('inscripcionForm').elements[campo].addEventListener('input',e=>{
  const noPermitidos=campo==='nombre'?/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ.'’ ]/g:/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ'’ ]/g;
  e.target.value=e.target.value.replace(noPermitidos,'');
 });
}
$('inscripcionForm').elements.telefono.addEventListener('input',e=>{
 e.target.value=e.target.value.replace(/\D/g,'').slice(0,10);
});
$('inscripcionForm').elements.edad.addEventListener('input',e=>{
 e.target.value=e.target.value.replace(/\D/g,'').slice(0,2);
});
$('inscripcionForm').elements.seccion_electoral.addEventListener('input',e=>{
 e.target.value=e.target.value.replace(/\D/g,'').slice(0,4);
});
async function inicioPublico(){
 view('publico',true);view('loginVista',false);
 try{
  const [inv,dist]=await Promise.all([esUrlPublicaFija?Promise.resolve({invitador_nombre:'el administrador'}):api('/api/public/invitacion/'+encodeURIComponent(tokenInvitacion)),api('/api/public/distritos')]);
  $('invitador').textContent=inv.invitador_nombre;
  const select=$('inscripcionForm').elements.distrito_numero;
  const selectedDistrict=$('distritoSeleccionado');
  const updateSelectedDistrict=()=>{selectedDistrict.textContent=select.value?`Distrito seleccionado: ${select.selectedOptions[0].textContent}`:'';};
  select.addEventListener('change',updateSelectedDistrict);
  for(const d of dist){const op=document.createElement('option');op.value=d.numero;op.textContent=`${String(d.numero).padStart(2,'0')} · ${d.cabecera}`;select.append(op);}
  updateSelectedDistrict();
 }catch(e){view('formVista',false);aviso(e.message,true);}
}
$('inscripcionForm').addEventListener('submit',e=>{
 e.preventDefault();if(revisando)return;
 const revisar=$('revisar');revisando=true;botonCargando(revisar,true,'Validando...');
 if(!e.target.reportValidity()){revisando=false;botonCargando(revisar,false);return;}
 pendiente=obj(e.target);
 pendiente.curp=pendiente.curp.toUpperCase().trim();
 pendiente.codigo_invitacion=pendiente.codigo_invitacion.toUpperCase().trim();
 if(pendiente.curp&&!/^[A-Z][AEIOUX][A-Z]{2}\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[HM][A-Z]{5}[A-Z0-9]\d$/.test(pendiente.curp)){
  revisando=false;botonCargando(revisar,false);return aviso('La CURP debe contener 18 caracteres y tener una estructura válida.',true);
 }
 const fields=[
  ['Nombre completo',nombre(pendiente)],['CURP',pendiente.curp?pendiente.curp.slice(0,4)+'**********'+pendiente.curp.slice(-4):'No proporcionada'],
  ['Edad',pendiente.edad],['Teléfono',pendiente.telefono],['Correo electrónico',pendiente.correo_electronico],
  ['Distrito federal',$('inscripcionForm').elements.distrito_numero.selectedOptions[0].textContent],
  ['Sección electoral',pendiente.seccion_electoral],['Referente',nombre(pendiente,'referente_')]
 ];
 $('resumenRevision').replaceChildren();for(const [label,value] of fields){let div=document.createElement('div');div.className='rounded-lg border border-slate-200 p-3';
  let h=document.createElement('div');h.className='font-bold text-guinda text-xs';h.textContent=label;
  let v=document.createElement('div');v.className='mt-1 break-words';v.textContent=value;div.append(h,v);$('resumenRevision').append(div);}
 view('formVista',false);view('revisionVista',true);$('revisionVista').scrollIntoView({behavior:'smooth'});revisando=false;botonCargando(revisar,false);
});
$('corregir').addEventListener('click',()=>{view('revisionVista',false);view('formVista',true);$('formVista').scrollIntoView({behavior:'smooth'});});
$('confirmar').addEventListener('click',async()=>{
 if(enviando||!pendiente)return;
 enviando=true;botonCargando($('confirmar'),true,'Enviando...');
 try{
  const p={...pendiente};if(tokenInvitacion&&!esUrlPublicaFija)p.token=tokenInvitacion;
  await api('/api/public/inscripciones',{method:'POST',body:JSON.stringify(p)});
  pendiente=null;$('inscripcionForm').reset();
  view('revisionVista',false);view('exitoVista',true);
  view('mensaje',false);history.replaceState(null,'',location.pathname);
  $('exitoVista').scrollIntoView({behavior:'smooth'});
 }catch(e){aviso(e.message,true);}
 finally{enviando=false;botonCargando($('confirmar'),false);}
});
$('loginForm').addEventListener('submit',async e=>{
 e.preventDefault();if(entrando||!e.target.reportValidity())return;entrando=true;botonCargando($('loginSubmit'),true,'Ingresando...');
 try{const r=await api('/api/auth/entrar',{method:'POST',body:JSON.stringify(obj(e.target))});mostrarAdmin(r.usuario);await cargarAdmin();}catch(err){aviso(err.message,true);}finally{entrando=false;botonCargando($('loginSubmit'),false);}
});
function mostrarAcceso(tipo){
 if(tipo==='responsable'&&$('tabResponsable').hidden)return;
 const admin=tipo==='admin';
 if($('loginVista').dataset.accessMode===tipo)return;
 $('loginVista').dataset.accessMode=tipo;
 view('loginForm',admin);view('responsableLoginForm',!admin);
 for(const [id,activo] of [['tabAdmin',admin],['tabResponsable',!admin]]){
  $(id).classList.toggle('active',activo);$(id).setAttribute('aria-selected',String(activo));$(id).tabIndex=activo?0:-1;
 }
 $('accessContextTitle').querySelector('.access-context-admin').setAttribute('aria-hidden',String(!admin));
 $('accessContextTitle').querySelector('.access-context-responsable').setAttribute('aria-hidden',String(admin));
 $('accessEditorialTitle').textContent=admin?'Una entrada clara a tu información.':'El seguimiento de tu equipo, en un lugar.';
 $('accessContextDescription').textContent=admin?'Gestiona invitaciones, consulta inscripciones y da seguimiento a cada registro desde un solo espacio.':'Consulta el total de inscripciones y revisa los registros vinculados con tu código de invitación.';
 document.querySelector('#loginVista .access-foot-index').textContent=admin?'01 / 02':'02 / 02';
}
$('tabAdmin').addEventListener('click',()=>mostrarAcceso('admin'));
$('tabResponsable').addEventListener('click',()=>mostrarAcceso('responsable'));
for(const input of document.querySelectorAll('#loginVista [data-error]')){
 const actualizarError=()=>{
  const invalido=input.matches(':user-invalid');
  if(invalido){input.setAttribute('aria-describedby',input.dataset.error);input.setAttribute('aria-invalid','true');}
  else{input.removeAttribute('aria-describedby');input.removeAttribute('aria-invalid');}
 };
 for(const evento of ['input','change','blur','invalid'])input.addEventListener(evento,()=>requestAnimationFrame(actualizarError));
}
for(const toggle of document.querySelectorAll('#loginVista [data-password-toggle]'))toggle.addEventListener('click',()=>{
 const input=$(toggle.dataset.passwordToggle),visible=input.type==='password';
 input.type=visible?'text':'password';
 toggle.textContent=visible?'Ocultar':'Mostrar';
 toggle.setAttribute('aria-label',`${visible?'Ocultar':'Mostrar'} ${input.id==='adminLlave'?'llave personal':'llave'}`);
 toggle.setAttribute('aria-pressed',String(visible));
 input.focus({preventScroll:true});
});
for(const id of ['tabAdmin','tabResponsable'])$(id).addEventListener('keydown',e=>{
 if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
 if($('tabResponsable').hidden)return;
 e.preventDefault();const next=e.key==='Home'?'tabAdmin':e.key==='End'?'tabResponsable':id==='tabAdmin'?'tabResponsable':'tabAdmin';
 $(next).click();$(next).focus();
});
$('responsableLoginForm').addEventListener('submit',async e=>{
 e.preventDefault();if(entrandoResponsable||!e.target.reportValidity())return;
 const datos=obj(e.target);
 if(datos.usuario.trim().toUpperCase()!==datos.llave.trim().toUpperCase())return aviso('Escribe el mismo código en Usuario y Llave.',true);
 entrandoResponsable=true;botonCargando($('responsableLoginSubmit'),true,'Consultando...');
 try{
  const r=await api('/api/responsable/entrar',{method:'POST',body:JSON.stringify(datos)});
  mostrarResponsable(r.responsable);await cargarMisRegistros();
 }catch(err){aviso(err.message,true);}
 finally{entrandoResponsable=false;botonCargando($('responsableLoginSubmit'),false);}
});
function mostrarAdmin(u){
 sesionActiva='admin';view('loginVista',false);view('publico',false);view('responsableVista',false);view('adminVista',true);view('salir',true);
 $('bienvenida').textContent=`Bienvenido/a, ${u.nombre} ${u.apellido_paterno||''}`;
 activarPresenciaAdmin(u.id);
}
function mostrarResponsable(r){
 sesionActiva='responsable';view('loginVista',false);view('publico',false);view('adminVista',false);view('responsableVista',true);view('salir',true);
 $('responsableNombre').textContent=r.invitador_nombre;
 $('responsableEquipo').textContent=`Equipo: ${r.destinatario_nombre}`;
}
async function cargarMisRegistros(pagina=1,button=null){
 if(cargandoResponsable)return;
 cargandoResponsable=true;
 $('responsableAnterior').disabled=true;$('responsableSiguiente').disabled=true;
 if(button)botonCargando(button,true,'Cargando...');
 try{
  const r=await api(`/api/responsable/inscripciones?pagina=${pagina}`);
  paginaResponsable=r.pagina;totalPaginasResponsable=Math.max(1,Math.ceil(r.total/r.tamano));
  $('responsableTotal').textContent=String(r.total);
  $('responsablePagina').textContent=`Página ${paginaResponsable} de ${totalPaginasResponsable}`;
  const body=$('tablaResponsable');body.replaceChildren();
  for(const x of r.registros){
   const tr=document.createElement('tr');celda(tr,x.nombre_completo);celda(tr,new Date(x.creado_en).toLocaleString('es-MX'));
   celda(tr,`${String(x.distrito_numero).padStart(2,'0')} · ${x.cabecera}`);body.append(tr);
  }
  if(!r.registros.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=3;
   td.className='p-4 text-center text-slate-500';td.textContent='Aún no hay registros en esta página.';tr.append(td);body.append(tr);}
  ajustarPaneles();$('contenedorRegistrosResponsable').scrollTop=0;
 }finally{
  if(button)botonCargando(button,false);
  $('responsableAnterior').disabled=paginaResponsable<=1;
  $('responsableSiguiente').disabled=paginaResponsable>=totalPaginasResponsable;
  cargandoResponsable=false;
 }
}
$('responsableAnterior').addEventListener('click',e=>cargarMisRegistros(paginaResponsable-1,e.currentTarget).catch(err=>aviso(err.message,true)));
$('responsableSiguiente').addEventListener('click',e=>cargarMisRegistros(paginaResponsable+1,e.currentTarget).catch(err=>aviso(err.message,true)));
function mostrarPanel(id){
 const tabs=[...document.querySelectorAll('.panel-tab')];
 if(!tabs.some(tab=>tab.dataset.panel===id))return;
 tabs.forEach(b=>{
  const active=b.dataset.panel===id,panel=$(b.dataset.panel);
  panel.hidden=!active;panel.classList.toggle('hidden',!active);
  b.classList.toggle('active',active);
  if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
 });
 ajustarPaneles();
 if(id==='panelMetricas'){
  api('/api/admin/resumen').then(renderRevision).catch(err=>aviso(err.message,true));
  cargarModificaciones(1,true).catch(err=>aviso(err.message,true));
 }
 if(id==='panelFichas')cargarUltimoCorte(!ultimoCorteCargado).catch(err=>{$('fichasUltimoCorte').textContent=`No se pudo consultar el último corte: ${err.message}`;});
}
document.querySelectorAll('.panel-tab').forEach(b=>b.addEventListener('click',()=>mostrarPanel(b.dataset.panel)));
$('salir').addEventListener('click',async()=>{
 if(saliendo)return;saliendo=true;botonCargando($('salir'),true,'Saliendo...');
 const idAnterior=adminActualId;
 try{if(sesionActiva==='admin')await detenerPresenciaAdmin();
  await api(sesionActiva==='responsable'?'/api/responsable/salir':'/api/auth/salir',{method:'POST'});location.href='/';}
 catch(e){if(idAnterior)activarPresenciaAdmin(idAnterior);aviso(e.message,true);saliendo=false;botonCargando($('salir'),false);}
});
function renderRevision(stats){
 const total=Number(stats.registros)||0,revisados=Number(stats.revisados)||0;
 const porcentaje=total?Math.round(revisados/total*100):0;
 const radial=$('revisionRadial');radial.style.setProperty('--progress',`${porcentaje}%`);
 radial.setAttribute('aria-valuenow',String(porcentaje));
 radial.setAttribute('aria-valuetext',`${revisados} de ${total} registros activos revisados`);
 $('revisionPorcentaje').textContent=`${porcentaje}%`;
 $('revisionTotalTexto').textContent=`${revisados.toLocaleString('es-MX')} de ${total.toLocaleString('es-MX')} registros activos revisados`;
}
async function cargarAdmin(filtro=null,pagina=1){
 const [stats,inv,totales]=await Promise.all([api('/api/admin/resumen'),api('/api/admin/invitaciones'),api('/api/admin/responsables')]);
 responsables=totales;renderMetricas();
 renderRevision(stats);
 $('kpis').textContent=`Inscripciones: ${stats.registros} · Distritos con registros: ${stats.distritos} · Invitaciones: ${stats.invitaciones}`;
 const body=$('tablaInvitaciones');body.replaceChildren();
 for(const x of inv){
  let tr=document.createElement('tr');celda(tr,x.invitador_nombre);celda(tr,x.destinatario_nombre);celda(tr,x.inscritos);
  celda(tr,x.vence_en?new Date(x.vence_en).toLocaleDateString('es-MX',{timeZone:'America/Mexico_City'}):'—');
  const status=x.estado==='revocada'?'Revocada':x.estado==='agotada'?'Agotada':x.vence_en&&new Date(x.vence_en)<new Date()?'Vencida':'Activa';celda(tr,status);
  let actions=celda(tr,'');const group=document.createElement('div');group.className='invitation-actions';
  group.append(botonAccion('Ver','view',()=>{clearTimeout(temporizadorBusquedaInscritos);reiniciarFiltrosInscritos();cargarInscritos(x.id,x.invitador_nombre);}),
   botonAccion('Editar','edit',()=>editarResponsable(x).catch(e=>aviso(e.message,true))));
  if(x.estado!=='revocada')group.append(botonAccion('Revocar','revoke',async()=>{
   if(!confirm('¿Revocar esta invitación? No se eliminarán registros existentes.'))return;
   try{await api(`/api/admin/invitaciones/${x.id}/revocar`,{method:'POST'});await cargarAdmin();}catch(e){aviso(e.message,true);}
  }));
  group.append(botonAccion('Eliminar','delete',()=>eliminarInvitacion(x).catch(e=>aviso(e.message,true))));
  actions.append(group);body.append(tr);
 }
 ajustarPaneles();
 await cargarInscritos(filtro?.id??null,filtro?.etiqueta??'',pagina);
}
async function cargarInscritos(id=null,etiqueta='',pagina=1){
 const solicitud=++solicitudInscritos;
 const busqueda=$('buscarInscritos').value.trim();
 const fechaDesde=$('inscritosFechaDesde').value,fechaHasta=$('inscritosFechaHasta').value,documentos=$('inscritosDocumentos').value;
 const tipoDocumento=$('inscritosTipoDocumento').value,estadoDocumento=$('inscritosEstadoDocumento').value;
 const hayFiltros=Boolean(busqueda||fechaDesde||fechaHasta||documentos!==''||tipoDocumento);
 const anterior=$('inscritosAnterior'),siguiente=$('inscritosSiguiente');
 anterior.disabled=true;siguiente.disabled=true;
 $('estadoInscritos').textContent='Cargando registros…';
 try{
  const params=new URLSearchParams({pagina:String(pagina),orden:ordenInscritos.col,direccion:ordenInscritos.dir});
  if(id)params.set('invitacion_id',id);
  if(busqueda)params.set('buscar',busqueda);
  if(fechaDesde)params.set('fecha_desde',fechaDesde);
  if(fechaHasta)params.set('fecha_hasta',fechaHasta);
  if(documentos!=='')params.set('documentos',documentos);
  if(tipoDocumento){params.set('tipo_documento',tipoDocumento);params.set('estado_documento',estadoDocumento);}
  const data=await api('/api/admin/inscripciones?'+params);
  if(solicitud!==solicitudInscritos)return;
  inscripciones=data.registros;paginaInscritos=data.pagina;totalPaginasInscritos=data.paginas;totalInscritos=data.total;
  filtroInscritos={id,etiqueta};
  $('tituloInscritos').textContent=id?`Registros · ${etiqueta}`:'Todos los registros';
  if(id)mostrarPanel('panelSeguimiento');
  renderInscritos();
  if(id&&pagina===1)$('tablaInscritos').closest('.card').scrollIntoView({behavior:'smooth'});
 }catch(e){if(solicitud===solicitudInscritos)aviso(e.message,true);}
 finally{if(solicitud===solicitudInscritos){
  anterior.disabled=paginaInscritos<=1;siguiente.disabled=paginaInscritos>=totalPaginasInscritos;
  const desde=totalInscritos?(paginaInscritos-1)*20+1:0,hasta=Math.min(paginaInscritos*20,totalInscritos);
  $('estadoInscritos').textContent=totalInscritos?`${desde}–${hasta} de ${totalInscritos} registros · Página ${paginaInscritos} de ${totalPaginasInscritos}`:hayFiltros?'No se encontraron registros con estos filtros.':'No hay registros para mostrar.';
 }}
}
function renderMetricas(){
 const contenedor=$('metricasResponsables');contenedor.replaceChildren();
 const select=$('responsableReporte'),anterior=select.value;
 select.replaceChildren(new Option('Selecciona un responsable',''));
 const total=responsables.reduce((s,x)=>s+x.registros,0);
 if(!responsables.length){const p=document.createElement('p');p.textContent='Aún no hay responsables con invitaciones.';contenedor.append(p);}
 for(const x of responsables){
  select.add(new Option(x.nombre,x.nombre));
  const card=document.createElement('article');card.className='metrica-card';
  const ring=document.createElement('div');ring.className='metrica-ring';
  const porcentaje=total?Math.round(x.registros/total*100):0;
  ring.style.setProperty('--progress',`${porcentaje}%`);
  const percent=document.createElement('span');percent.textContent=`${porcentaje}%`;ring.append(percent);
  const title=document.createElement('h4');title.className='break-words';
  const abrirCodigos=document.createElement('button');abrirCodigos.type='button';abrirCodigos.className='metric-name-button';
  abrirCodigos.textContent=x.nombre;abrirCodigos.setAttribute('aria-label',`Ver códigos de invitación de ${x.nombre}`);
  abrirCodigos.addEventListener('click',()=>mostrarCodigosResponsable(x.nombre));title.append(abrirCodigos);
  const count=document.createElement('p');count.className='text-2xl font-extrabold';count.textContent=String(x.registros);
  const caption=document.createElement('p');caption.className='text-xs text-slate-500';caption.textContent=`registros · ${x.invitaciones} invitación(es)`;
  card.append(ring,title,count,caption);contenedor.append(card);
 }
 select.value=anterior;$('exportarResponsable').disabled=!select.value;
 ajustarPaneles();
}
async function mostrarCodigosResponsable(nombreResponsable){
 Swal.fire({...estiloDialogo,title:'Consultando invitaciones',
  html:'<p>Buscando los códigos de este responsable…</p>',showCancelButton:false,showConfirmButton:false,
  allowOutsideClick:false,allowEscapeKey:false,didOpen:()=>Swal.showLoading()});
 let invitaciones;
 try{invitaciones=await api('/api/admin/responsables/invitaciones?nombre='+encodeURIComponent(nombreResponsable));}
 catch(e){Swal.close();await Swal.fire({...estiloDialogo,title:'No se pudieron consultar los códigos',text:e.message,showCancelButton:false,confirmButtonText:'Cerrar'});return;}
 Swal.close();
 await Swal.fire({...estiloDialogo,title:'Códigos de invitación',showCancelButton:false,confirmButtonText:'Cerrar',
  html:'<span class="cots-dialog-eyebrow">Responsable</span><strong id="nombreCodigos" class="cots-dialog-name"></strong><div id="listaCodigos" class="codes-list"></div>',
  didOpen:()=>{
   $('nombreCodigos').textContent=nombreResponsable;
   const lista=$('listaCodigos');
   if(!invitaciones.length){const p=document.createElement('p');p.textContent='Este responsable no tiene invitaciones disponibles en el seguimiento.';lista.append(p);return;}
   for(const i of invitaciones){
    const card=document.createElement('article');card.className='codes-item';
    const equipo=document.createElement('strong');equipo.textContent=i.destinatario_nombre;
    const fecha=document.createElement('p');fecha.className='codes-meta';
    const estado=i.estado==='revocada'?'Revocada':i.estado==='agotada'?'Agotada':i.vence_en&&new Date(i.vence_en)<=new Date()?'Vencida':'Activa';
    fecha.textContent=`${estado} · Creada el ${new Date(i.creada_en).toLocaleDateString('es-MX')}`;
    card.append(equipo,fecha);
    if(i.codigo_invitacion){
     const code=document.createElement('code');code.className='codes-value';code.textContent=i.codigo_invitacion;
     const copiar=document.createElement('button');copiar.type='button';copiar.className='codes-copy';copiar.textContent='Copiar código';
     copiar.addEventListener('click',async()=>{
      try{await navigator.clipboard.writeText(i.codigo_invitacion);copiar.textContent='Copiado';}
      catch{copiar.textContent='Selecciona el código para copiarlo';}
     });card.append(code,copiar);
    }else{
     const p=document.createElement('p');p.className='codes-unavailable';p.textContent='Código no disponible: se generó antes de habilitar esta consulta.';
     const vincular=document.createElement('button');vincular.type='button';vincular.className='codes-copy';vincular.textContent='Tengo el código original';
     vincular.addEventListener('click',()=>{Swal.close();vincularCodigoExistente(i,nombreResponsable);});card.append(p,vincular);
    }
    lista.append(card);
   }
  }});
}
async function vincularCodigoExistente(invitacion,nombreResponsable){
 await Swal.fire({...estiloDialogo,title:'Vincular código existente',
  html:'<span class="cots-dialog-eyebrow">Sin cambiar la invitación</span><p>Escribe el código original de este equipo. Se comprobará antes de guardarlo cifrado.</p>',
  input:'text',inputPlaceholder:'XXXX-XXXX-XXXX-XXXX',
  inputAttributes:{maxlength:'19',autocomplete:'off','aria-label':'Código original de invitación'},
  confirmButtonText:'Verificar y guardar',showLoaderOnConfirm:true,
  preConfirm:async value=>{
   const codigo_invitacion=value.trim().toUpperCase();
   if(!/^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/.test(codigo_invitacion)){
    Swal.showValidationMessage('Escribe el código completo con guiones.');return false;
   }
   try{return await api(`/api/admin/invitaciones/${invitacion.id}/vincular-codigo`,{method:'POST',body:JSON.stringify({codigo_invitacion})});}
   catch(e){Swal.showValidationMessage(e.message);return false;}
  }});
 await mostrarCodigosResponsable(nombreResponsable);
}
window.addEventListener('resize',ajustarPaneles);
document.fonts?.ready.then(ajustarPaneles);
$('responsableReporte').addEventListener('change',e=>{$('exportarResponsable').disabled=!e.target.value;});
async function descargarExcel(button,responsable){
 botonCargando(button,true,'Preparando Excel...');
 try{
  const query=responsable?'?responsable='+encodeURIComponent(responsable):'';
  const response=await fetch('/api/admin/reportes/inscripciones.xlsx'+query,{credentials:'same-origin'});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||'No se pudo generar el reporte');}
  const blob=await response.blob();const url=URL.createObjectURL(blob);
  const link=document.createElement('a');link.href=url;link.download=responsable?'reporte-responsable.xlsx':'reporte-general.xlsx';
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
 }catch(e){aviso(e.message,true);}finally{botonCargando(button,false);}
}
$('exportarGeneral').addEventListener('click',()=>descargarExcel($('exportarGeneral')));
$('exportarResponsable').addEventListener('click',()=>descargarExcel($('exportarResponsable'),$('responsableReporte').value));
const fechaHoraLocal=fecha=>`${fecha.getFullYear()}-${String(fecha.getMonth()+1).padStart(2,'0')}-${String(fecha.getDate()).padStart(2,'0')}T${String(fecha.getHours()).padStart(2,'0')}:${String(fecha.getMinutes()).padStart(2,'0')}`;
const ahoraModificaciones=new Date();
$('modificacionesHasta').value=fechaHoraLocal(new Date(ahoraModificaciones.getTime()+60000));
$('modificacionesDesde').value=fechaHoraLocal(new Date(ahoraModificaciones.getTime()-7*86400000));
let rangoModificacionesConsultado=null,paginaModificaciones=1,totalPaginasModificaciones=1;
let hastaModificacionesFijo=false;
function rangoModificacionesActual(){
 const form=$('modificacionesForm');
 if(!hastaModificacionesFijo)$('modificacionesHasta').value=fechaHoraLocal(new Date(Date.now()+60000));
 if(!form.reportValidity())return null;
 const desde=new Date($('modificacionesDesde').value),hasta=new Date($('modificacionesHasta').value);
 if(!Number.isFinite(desde.getTime())||!Number.isFinite(hasta.getTime())||desde>=hasta){
  $('modificacionesHasta').setCustomValidity('La fecha y hora final debe ser posterior a la inicial.');
  form.reportValidity();return null;
 }
 return {desde:desde.toISOString(),hasta:hasta.toISOString()};
}
async function cargarModificaciones(pagina=1,nuevoRango=false){
 const button=$('consultarModificaciones');if(button.disabled)return;
 const rango=nuevoRango?rangoModificacionesActual():rangoModificacionesConsultado;
 if(!rango)return;
 if(nuevoRango)rangoModificacionesConsultado=rango;
 botonCargando(button,true,'Consultando...');
 $('modificacionesAnterior').disabled=true;$('modificacionesSiguiente').disabled=true;
 $('estadoModificaciones').textContent='Consultando modificaciones…';
 try{
  const query=new URLSearchParams({...rango,pagina:String(pagina)});
  const data=await api('/api/admin/reportes/modificaciones?'+query);
  const body=$('tablaModificaciones');body.replaceChildren();
  for(const r of data.registros){
   const tr=document.createElement('tr');
   celda(tr,r.id);celda(tr,r.nombre_completo);celda(tr,r.invitador_nombre);
   celda(tr,new Date(r.ultima_en).toLocaleString('es-MX',{timeZone:'America/Mexico_City',dateStyle:'short',timeStyle:'short'}));
   const cambio=celda(tr,`${r.ultimo_cambio}${r.ultimo_documento?` · ${r.ultimo_documento}`:''}`);
   if(r.ultimo_admin_nombre){const actor=document.createElement('small');actor.className='block text-slate-600 mt-1';actor.textContent=`Por ${r.ultimo_admin_nombre}`;cambio.append(actor);}
   celda(tr,r.cambios.join('; '));celda(tr,r.pdf_actuales);celda(tr,r.revisado?'Revisado':'Pendiente');
   body.append(tr);
  }
  if(!data.registros.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=8;td.textContent='No hay registros modificados en este rango.';tr.append(td);body.append(tr);}
  paginaModificaciones=data.pagina;totalPaginasModificaciones=Math.max(1,Math.ceil(data.total/20));
  $('estadoModificaciones').textContent=`${data.total.toLocaleString('es-MX')} registros · página ${paginaModificaciones} de ${totalPaginasModificaciones}`;
  $('modificacionesAnterior').disabled=paginaModificaciones<=1;
  $('modificacionesSiguiente').disabled=paginaModificaciones>=totalPaginasModificaciones;
 }catch(err){$('estadoModificaciones').textContent='No se pudo consultar la tabla.';throw err;}
 finally{botonCargando(button,false);}
}
$('modificacionesForm').addEventListener('submit',e=>{e.preventDefault();cargarModificaciones(1,true).catch(err=>aviso(err.message,true));});
$('modificacionesAnterior').addEventListener('click',()=>cargarModificaciones(paginaModificaciones-1).catch(err=>aviso(err.message,true)));
$('modificacionesSiguiente').addEventListener('click',()=>cargarModificaciones(paginaModificaciones+1).catch(err=>aviso(err.message,true)));
$('exportarModificaciones').addEventListener('click',async()=>{
 const button=$('exportarModificaciones');if(button.disabled)return;
 const rango=rangoModificacionesActual();if(!rango)return;
 botonCargando(button,true,'Preparando Excel...');
 try{
  const query=new URLSearchParams(rango);
  const response=await fetch('/api/admin/reportes/modificaciones.xlsx?'+query,{credentials:'same-origin',cache:'no-store'});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||'No se pudo generar el reporte de modificaciones.');}
  const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');
  link.href=url;link.download='reporte-modificaciones.xlsx';document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
 }catch(err){aviso(err.message,true);}finally{botonCargando(button,false);}
});
for(const id of ['modificacionesDesde','modificacionesHasta'])$(id).addEventListener('input',()=>{
 if(id==='modificacionesHasta')hastaModificacionesFijo=true;
 $('modificacionesHasta').setCustomValidity('');rangoModificacionesConsultado=null;
 $('tablaModificaciones').replaceChildren();$('modificacionesAnterior').disabled=true;$('modificacionesSiguiente').disabled=true;
 $('estadoModificaciones').textContent='Consulta el nuevo rango para ver sus cambios.';
});
async function descargarReporteDocumentacion(button,params=null,nombreArchivo='reporte-documentacion.xlsx'){
 if(button.disabled)return;
 botonCargando(button,true,'Preparando Excel...');
 try{
  const query=params?'?'+params.toString():'';
  const response=await fetch('/api/admin/reportes/documentacion.xlsx'+query,{credentials:'same-origin',cache:'no-store'});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||'No se pudo generar el control de documentos.');}
  const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');
  link.href=url;link.download=nombreArchivo;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
 }catch(e){aviso(e.message,true);}finally{botonCargando(button,false);if(button.id==='exportarDocumentacionFiltrada')actualizarExportacionDocumentosFiltrada();}
}
$('exportarDocumentacion').addEventListener('click',()=>descargarReporteDocumentacion($('exportarDocumentacion')));
$('inscritosDocumentos').addEventListener('change',actualizarExportacionDocumentosFiltrada);
actualizarExportacionDocumentosFiltrada();
$('exportarDocumentacionFiltrada').addEventListener('click',()=>{
 const button=$('exportarDocumentacionFiltrada'),cantidad=$('inscritosDocumentos').value;
 if(button.disabled||cantidad===''||!validarFiltrosInscritos())return;
 const params=new URLSearchParams({vista:'tabla',documentos:cantidad});
 const buscar=$('buscarInscritos').value.trim(),desde=$('inscritosFechaDesde').value,hasta=$('inscritosFechaHasta').value;
 if(buscar)params.set('buscar',buscar);
 if(desde)params.set('fecha_desde',desde);
 if(hasta)params.set('fecha_hasta',hasta);
 if(filtroInscritos.id)params.set('invitacion_id',filtroInscritos.id);
 const tipoDocumento=$('inscritosTipoDocumento').value;
 if(tipoDocumento){params.set('tipo_documento',tipoDocumento);params.set('estado_documento',$('inscritosEstadoDocumento').value);}
 descargarReporteDocumentacion(button,params,`reporte-documentacion-${cantidad}-pdf.xlsx`);
});
$('exportarLayoutRefuerzo').addEventListener('click',async()=>{
 const button=$('exportarLayoutRefuerzo');botonCargando(button,true,'Preparando reporte...');
 try{
  const response=await fetch('/api/admin/reportes/layout-cot-refuerzo.xlsx',{credentials:'same-origin'});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||'No se pudo generar el reporte final.');}
  const url=URL.createObjectURL(await response.blob());
  const link=document.createElement('a');link.href=url;link.download='reporte-final-layout-cot-refuerzo.xlsx';
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
 }catch(e){aviso(e.message,true);}finally{botonCargando(button,false);}
});
let filtroFichas=null,revisionFichas=[],ultimoCorteCargado=false;
let filtroHDO=null,revisionHDO=[];
$('hdoAutoUltimo').addEventListener('change',event=>{
 const box=$('hdoRevision');
 for(const group of revisionHDO){
  const select=box.querySelector(`select[data-group="${group.id}"]`);
  if(!select)continue;
  if(event.target.checked){
   if(select.value||!group.registros.length)continue;
   select.value=String(group.registros.at(-1).id);
   select.dataset.auto=select.value;
  }else{
   if(select.value===select.dataset.auto)select.value='';
   delete select.dataset.auto;
  }
 }
});
$('consultarHDO').addEventListener('click',async()=>{
 const button=$('consultarHDO');if(button.disabled)return;
 botonCargando(button,true,'Consultando...');
 try{
  const data=await api('/api/admin/reportes/hdo/previa');
  if(!Array.isArray(data.duplicados)||!Array.isArray(data.revision)||typeof data.firma!=='string'||!/^\d+$/.test(data.hasta_id))throw Error('La consulta HDO llegó incompleta.');
  filtroHDO={firma:data.firma,hasta_id:data.hasta_id};revisionHDO=data.revision;
  $('hdoResumen').textContent=`${data.fichas} fichas · ${data.duplicados.reduce((n,g)=>n+g.omitidos_ids.length,0)} duplicados comprobados omitidos · ${data.revision.length} grupos para revisar · ${data.fotos_no_disponibles} fotografías no disponibles.`;
  $('hdoAutoUltimo').checked=false;
  $('hdoAutoLabel').hidden=data.revision.length===0;
  $('hdoAyuda').hidden=data.revision.length===0;
  const box=$('hdoRevision');box.replaceChildren();
  for(const group of data.revision){
   const card=document.createElement('div');card.className='fichas-review';
   const detail=document.createElement('p');detail.className='text-sm';
   detail.textContent=group.registros.map(r=>`#${r.id} ${r.nombre} (distrito ${r.distrito}, sección ${r.seccion})`).join(' · ');
   const label=document.createElement('label');label.className='block mt-2';
   const title=document.createElement('span');title.className='label';title.textContent='¿Son la misma persona?';
   const select=document.createElement('select');select.className='field';select.required=true;select.dataset.group=group.id;
   select.add(new Option('Selecciona una decisión',''));
   select.add(new Option('Personas distintas: conservar todas','todos'));
   group.registros.forEach(r=>select.add(new Option(`Misma persona: conservar #${r.id} ${r.nombre}`,String(r.id))));
   select.addEventListener('change',()=>{delete select.dataset.auto;});
   label.append(title,select);card.append(detail,label);box.append(card);
  }
  $('descargarHDO').disabled=data.fichas===0||data.fotos_no_disponibles>0;
  $('hdoEstado').textContent=data.fotos_no_disponibles?'Faltan fotografías en este servidor. Genera el reporte donde está montado el disco.':'';
  $('hdoResultado').hidden=false;view('hdoResultado',true);
 }catch(err){filtroHDO=null;$('hdoResultado').hidden=true;view('hdoResultado',false);aviso(err.message,true);}
 finally{botonCargando(button,false);}
});
$('descargarHDO').addEventListener('click',async()=>{
 if(!filtroHDO||$('descargarHDO').disabled)return;
 const decisiones={};
 for(const group of revisionHDO){
  const select=$('hdoRevision').querySelector(`select[data-group="${group.id}"]`);
  if(!select.reportValidity())return;
  decisiones[group.id]=select.value;
 }
 const button=$('descargarHDO'),estado=$('hdoEstado');
 botonCargando(button,true,'Generando ZIP...');estado.textContent='Preparando Excel y fichas…';
 try{
  const response=await fetch('/api/admin/reportes/hdo/descargar',{method:'POST',credentials:'same-origin',
   headers:{'Content-Type':'application/json'},body:JSON.stringify({...filtroHDO,decisiones})});
  if(!response.ok){const body=await response.json().catch(()=>({}));throw Error(body.error||'No se pudo generar el reporte HDO.');}
  const total=response.headers.get('X-Fichas-Total');
  let blob,bytes=0;
  if(response.body){
   const reader=response.body.getReader(),chunks=[];
   while(true){
    const {done,value}=await reader.read();if(done)break;
    chunks.push(value);bytes+=value.byteLength;
    estado.textContent=`Generando ${total||'las'} fichas y descargando ZIP: ${(bytes/1048576).toFixed(1)} MB recibidos…`;
   }
   blob=new Blob(chunks,{type:'application/zip'});
  }else{blob=await response.blob();bytes=blob.size;}
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download='reporte-cots-hdo.zip';document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
  estado.textContent=`ZIP listo: ${total||'las'} fichas y cots_HDO.xlsx · ${(bytes/1048576).toFixed(1)} MB.`;
 }catch(err){estado.textContent='La descarga no terminó.';aviso(err.message,true);}
 finally{botonCargando(button,false);}
});
const fechaLocal=date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}T${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`;
const fechaCorte=date=>new Intl.DateTimeFormat('es-MX',{dateStyle:'medium',timeStyle:'short'}).format(new Date(date));
async function cargarUltimoCorte(actualizarDesde=false){
 const revisadas=$('fichasTipoCorte').value==='revisadas';
 const {ultimo}=await api('/api/admin/reportes/fichas/ultimo-corte'+(revisadas?'?revisadas=true':''));
 const mostrarReinicio=revisadas&&Boolean(ultimo?.detalle?.hasta);
 $('reiniciarCorteFinal').hidden=!mostrarReinicio;
 view('reiniciarCorteFinal',mostrarReinicio);
 if(ultimo?.detalle?.hasta){
  $('fichasUltimoCorte').textContent=`Último corte completado: ${fechaCorte(ultimo.detalle.desde)} a ${fechaCorte(ultimo.detalle.hasta)} · ${ultimo.detalle.registros} registros · ${ultimo.detalle.documentos} PDF.`;
  if(actualizarDesde)$('fichasDesde').value=fechaLocal(new Date(ultimo.detalle.hasta));
 }else $('fichasUltimoCorte').textContent='Todavía no hay cortes registrados. Elige el inicio de tu primer corte.';
 ultimoCorteCargado=true;
}
$('reiniciarCorteFinal').addEventListener('click',async()=>{
 const button=$('reiniciarCorteFinal');if(button.disabled||button.hidden)return;
 const decision=await Swal.fire({...estiloDialogo,title:'Reiniciar cortes de entrega final',
  text:'Podrás elegir una fecha anterior para el primer reporte oficial. El corte de prueba quedará en el historial de auditoría. No se eliminarán registros, fichas, fotografías ni documentos.',
  icon:'question',iconColor:'#BC955C',confirmButtonText:'Reiniciar cortes'});
 if(!decision.isConfirmed)return;
 botonCargando(button,true,'Reiniciando...');
 try{
  await api('/api/admin/reportes/fichas/reiniciar-corte-final',{method:'POST',body:'{}'});
  filtroFichas=null;view('fichasResultado',false);
  $('fichasDesde').value='';
  await cargarUltimoCorte(false);
  aviso('Cortes de entrega final reiniciados. Selecciona el inicio y fin del primer reporte oficial.');
 }catch(err){aviso(err.message,true);}
 finally{botonCargando(button,false);}
});
const inicioAyer=new Date();inicioAyer.setDate(inicioAyer.getDate()-1);inicioAyer.setHours(0,0,0,0);
$('fichasDesde').value=fechaLocal(inicioAyer);$('fichasHasta').value=fechaLocal(new Date());
$('fichasTipoCorte').addEventListener('change',()=>{
 const final=$('fichasTipoCorte').value==='revisadas';
 $('fichasDescripcion').textContent=final?'El corte final usa la fecha y hora en que administración aprobó cada registro. Solo incluye registros activos, revisados y con documentos PDF. Cada ZIP contiene el layout, las fichas y sus PDF organizados por distrito y sección. Si reabres y apruebas un registro de nuevo, aparecerá en un corte posterior.':'Selecciona el horario del corte según la última carga o actualización de PDF de cada registro. Si sus documentos cambian después de un corte, volverá a aparecer en el siguiente con sus archivos vigentes. El ZIP incluye LayoutCotRefuerzo.xlsx y las fichas con sus PDF por distrito y sección.';
 $('consultarFichas').textContent=final?'Consultar registros revisados':'Consultar registros con documentos';
 $('fichasUltimoCorte').textContent='Consultando último corte…';
 filtroFichas=null;view('fichasResultado',false);cargarUltimoCorte(true).catch(err=>aviso(err.message,true));
});
$('reporteFichasForm').addEventListener('input',()=>{filtroFichas=null;view('fichasResultado',false);});
$('reporteFichasForm').addEventListener('submit',async e=>{
 e.preventDefault();if(!e.target.reportValidity()||$('consultarFichas').disabled)return;
 const desde=new Date($('fichasDesde').value),hasta=new Date($('fichasHasta').value);
 if(!Number.isFinite(+desde)||!Number.isFinite(+hasta)||desde>=hasta){aviso('El fin del corte debe ser posterior al inicio.',true);return;}
 const filtro={documentadas:'true',...( $('fichasTipoCorte').value==='revisadas'?{revisadas:'true'}:{}),desde:desde.toISOString(),hasta:hasta.toISOString()};
 botonCargando($('consultarFichas'),true,'Consultando...');
 try{
  $('fichasDescargaEstado').textContent='';
  const params=new URLSearchParams(filtro);
  const data=await api(`/api/admin/reportes/fichas/previa?${params}`);
  if(!data||!Array.isArray(data.duplicados)||!Array.isArray(data.revision)||typeof data.firma!=='string'||!Number.isFinite(data.encontrados)||!Number.isFinite(data.fichas)||!Number.isFinite(data.documentos)||!Number.isFinite(data.sin_foto)||!Number.isFinite(data.fotos_no_disponibles))throw Error('La respuesta de fichas está incompleta. Actualiza la página e inténtalo de nuevo.');
  filtroFichas={...filtro,firma:data.firma};revisionFichas=data.revision;
  $('fichasResumen').textContent=`${data.fichas} registros con documentación · ${data.documentos} archivos PDF · ${data.sin_foto} sin fotografía registrada · ${data.fotos_no_disponibles} fotografías registradas no disponibles en este servidor.`;
  $('fichasFotosAviso').textContent=data.fotos_no_disponibles?`No se generará un ZIP con fotografías faltantes. Hay ${data.fotos_no_disponibles} archivo(s) de foto registrados en la base de datos que este servidor no puede leer. Genera el reporte en el servidor que tiene montado el disco de fotografías o restaura los archivos antes de descargar.`:'';
  view('fichasFotosAviso',data.fotos_no_disponibles>0);
  const box=$('fichasRevision');box.replaceChildren();
  if(data.duplicados.length){const p=document.createElement('p');p.className='text-sm text-slate-600 mb-3';p.textContent=`Duplicados omitidos: ${data.duplicados.map(g=>`se conserva #${g.conservado_id}; se omite ${g.omitidos_ids.map(id=>'#'+id).join(', ')}`).join(' · ')}`;box.append(p);}
  if(data.revision.length){const heading=document.createElement('h5');heading.className='font-bold text-guinda mb-2';heading.textContent='Coincidencias que requieren tu decisión';box.append(heading);
   const help=document.createElement('p');help.className='text-sm text-slate-600 mb-3';help.textContent='Una diferencia de escritura puede ser la misma persona o alguien distinto. Revisa cada grupo antes de descargar.';box.append(help);
   for(const group of data.revision){
    const card=document.createElement('div');card.className='fichas-review';
    const names=document.createElement('p');names.className='text-sm';names.textContent=group.registros.map(r=>`#${r.id} ${r.nombre} (distrito ${r.distrito}, sección ${r.seccion})`).join(' · ');
    const label=document.createElement('label');label.className='block mt-2';const caption=document.createElement('span');caption.className='label';caption.textContent='Decisión para este grupo';
    const select=document.createElement('select');select.className='field';select.required=true;select.dataset.group=group.id;
    select.add(new Option('Selecciona una opción',''));select.add(new Option('Son personas distintas: conservar todas','todos'));
    group.registros.forEach(r=>select.add(new Option(`Es la misma persona: conservar #${r.id} ${r.nombre}`,String(r.id))));
    label.append(caption,select);card.append(names,label);box.append(card);
   }
  }
  $('descargarFichas').disabled=data.fichas===0||data.fotos_no_disponibles>0;view('fichasResultado',true);
 }catch(err){filtroFichas=null;view('fichasResultado',false);aviso(err.message,true);}finally{botonCargando($('consultarFichas'),false);}
});
$('descargarFichas').addEventListener('click',async()=>{
 if(!filtroFichas||$('descargarFichas').disabled)return;
 const decisions={};
 for(const group of revisionFichas){const select=$('fichasRevision').querySelector(`select[data-group="${group.id}"]`);if(!select.reportValidity())return;decisions[group.id]=select.value;}
 const button=$('descargarFichas'),estado=$('fichasDescargaEstado');
 botonCargando(button,true,'Preparando ZIP...');estado.textContent='Preparando las fichas del rango seleccionado…';
 try{
  const response=await fetch('/api/admin/reportes/fichas/descargar',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({...filtroFichas,decisiones:decisions})});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||'No se pudo generar el reporte.');}
  const total=response.headers.get('X-Fichas-Total');
  let blob;
  if(response.body){
   const reader=response.body.getReader(),chunks=[];let bytes=0;
   while(true){const {done,value}=await reader.read();if(done)break;chunks.push(value);bytes+=value.byteLength;
    estado.textContent=`Generando ${total||'las'} fichas con documentos y descargando ZIP: ${(bytes/1048576).toFixed(1)} MB recibidos…`;
   }
   blob=new Blob(chunks,{type:'application/zip'});
  }else blob=await response.blob();
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=`${filtroFichas.revisadas?'fichas-revisadas':'fichas-curriculares'}-${new Date().toISOString().slice(0,10)}.zip`;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  estado.textContent=`ZIP listo: ${total||'las'} fichas con documentos y LayoutCotRefuerzo.xlsx.`;
  await cargarUltimoCorte(true).catch(()=>{});
 }catch(err){estado.textContent='La descarga no terminó.';aviso(err.message,true);}finally{botonCargando(button,false);}
});
function celdaFicha(row,value){const td=document.createElement('td');td.textContent=value==null?'':String(value);row.append(td);}
function mesAnio(value){return value?`${value.slice(5,7)}/${value.slice(0,4)}`:'';}
function nombreArchivoFicha(value){
 const nombreLimpio=String(value||'').replace(/[<>:"/\\|?*\u0000-\u001F]/g,'').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'');
 return `Ficha curricular - ${nombreLimpio||'Registro'}`.slice(0,180);
}
async function verFichaAdmin(x,button){
 if(fichaAdminCargando)return;
 fichaAdminCargando=true;botonCargando(button,true,'Abriendo...');
 try{
  const data=await api(`/api/admin/inscripciones/${x.id}/ficha`),r=data.registro;
  const sheet=document.querySelector('#confirmPreviewPane .curriculum-sheet').cloneNode(true);
  const nombreRow=sheet.querySelector('#confirmPreviewNombre');nombreRow.replaceChildren();
  [r.nombre,r.apellido_paterno,r.apellido_materno].forEach(value=>celdaFicha(nombreRow,value));
  const experiencias=sheet.querySelector('#confirmPreviewExperiencias');experiencias.replaceChildren();
  for(let i=0;i<5;i++){
   const row=document.createElement('tr'),e=data.experiencias[i];
   if(i===0&&r.sin_experiencia_laboral){const cell=document.createElement('td');cell.colSpan=3;cell.textContent='Sin experiencia laboral';row.append(cell);experiencias.append(row);continue;}
   celdaFicha(row,e?.puesto);celdaFicha(row,e?.institucion);
   celdaFicha(row,e?.periodo_inicio?`${mesAnio(e.periodo_inicio)}${e.periodo_fin?` — ${mesAnio(e.periodo_fin)}`:''}`:'');
   experiencias.append(row);
  }
  const formacion=sheet.querySelector('#confirmPreviewFormacion');formacion.replaceChildren();
  celdaFicha(formacion,r.nivel_estudios);celdaFicha(formacion,r.estatus_estudios);
  const cursos=sheet.querySelector('#confirmPreviewCursos');cursos.replaceChildren();celdaFicha(cursos,r.cursos);
  const photo=sheet.querySelector('#confirmPreviewFoto');
  const fotoPredeterminada='/assests/ficha-foto-placeholder.png';
  photo.width=96;photo.height=96;
  photo.alt=r.tiene_foto?`Fotografía de ${nombre(r)}`:'Espacio para fotografía';
  photo.src=r.tiene_foto?`/api/admin/inscripciones/${x.id}/foto`:fotoPredeterminada;
  try{await photo.decode();}catch{
   photo.src=fotoPredeterminada;photo.alt='Espacio para fotografía';
   await photo.decode().catch(()=>{});
  }
  sheet.querySelectorAll('[id]').forEach(node=>node.removeAttribute('id'));
  $('adminFichaTitulo').textContent=`Ficha curricular · ${nombre(r)}`;
  $('adminFichaEstado').textContent=r.tiene_ficha?'Ficha guardada':'Ficha complementaria pendiente';
  $('adminFichaContenido').replaceChildren(sheet);
  $('adminPrintFicha').replaceChildren(sheet.cloneNode(true));
  $('adminPrintFicha').dataset.nombreArchivo=nombreArchivoFicha(nombre(r));
  $('adminFichaDialog').showModal();
  iniciarRevisionEnVivo(x.id);
 }catch(e){aviso(e.message,true);}finally{fichaAdminCargando=false;botonCargando(button,false);}
}
$('adminFichaCerrar').addEventListener('click',()=>{$('adminFichaDialog').close();terminarRevisionEnVivo();});
$('adminFichaDialog').addEventListener('cancel',()=>terminarRevisionEnVivo());
$('adminDocumentosCerrar').addEventListener('click',()=>{$('adminDocumentosDialog').close();terminarRevisionEnVivo();});
$('adminDocumentosDialog').addEventListener('cancel',()=>terminarRevisionEnVivo());
$('adminDocumentosDialog').addEventListener('close',()=>{
 const frame=$('adminDocumentoPreview');frame.removeAttribute('src');frame.hidden=true;delete frame.dataset.tipo;
 $('adminDocumentoAbrir').hidden=true;$('adminDocumentoPreviewTitulo').textContent='Vista previa';
 $('adminDocumentoPreviewVacio').textContent='Selecciona un PDF para visualizarlo.';
 $('adminDocumentoPreviewVacio').hidden=false;
});
$('adminFichaImprimir').addEventListener('click',()=>{
 const printArea=$('adminPrintFicha');if(!printArea.firstElementChild)return;
 const tituloAnterior=document.title;
 let restaurado=false;
 const restaurarTitulo=()=>{
  if(restaurado)return;restaurado=true;document.title=tituloAnterior;
  window.removeEventListener('afterprint',restaurarTitulo);window.removeEventListener('focus',restaurarTitulo);
 };
 document.title=printArea.dataset.nombreArchivo||'Ficha curricular';
 window.addEventListener('afterprint',restaurarTitulo,{once:true});
 window.addEventListener('focus',restaurarTitulo,{once:true});
 try{window.print();}catch(e){restaurarTitulo();aviso('No fue posible abrir la impresión.',true);}
});
const nombresDocumentos={ine_frente:'INE · parte frontal al 200%',ine_reverso:'INE · parte trasera al 200%',acta_nacimiento:'Acta de nacimiento',comprobante_domicilio:'Comprobante de domicilio',estado_cuenta:'Carátula del estado de cuenta',constancia_fiscal:'Constancia de situación fiscal',curp_actualizada:'CURP actualizada'};
let documentosAdminActual=null;
function actualizarDocumentosMarcados(){
 const marcados=[...$('adminDocumentosLista').querySelectorAll('input[data-documento-malo]:checked')];
 $('adminDocumentosRevocar').disabled=marcados.length===0;
 const aprobar=$('adminDocumentosAprobar');
 aprobar.hidden=Boolean(documentosAdminActual?.x.revisado);
 aprobar.disabled=marcados.length>0||!$('adminDocumentosLista').querySelector('input[data-documento-malo]');
 $('adminDocumentosSeleccion').textContent=marcados.length?`${marcados.length} documento${marcados.length===1?'':'s'} marcado${marcados.length===1?'':'s'} para revocar.`:'Ningún documento marcado.';
}
function mostrarDocumentoEnVisor(x,tipo,etiqueta){
 const frame=$('adminDocumentoPreview');
 if(frame.dataset.tipo===tipo)return;
 const url=`/api/admin/inscripciones/${x.id}/documentos/${tipo}`;
 frame.dataset.tipo=tipo;frame.title=`Vista previa: ${etiqueta}`;frame.src=url;frame.hidden=false;
 $('adminDocumentoPreviewTitulo').textContent=etiqueta;
 $('adminDocumentoPreviewVacio').hidden=true;
 const abrir=$('adminDocumentoAbrir');abrir.href=url;abrir.hidden=false;
 abrir.setAttribute('aria-label',`Abrir ${etiqueta} de ${nombre(x)} en otra pestaña`);
 for(const boton of $('adminDocumentosLista').querySelectorAll('[data-ver-documento]'))
  boton.setAttribute('aria-pressed',String(boton.dataset.verDocumento===tipo));
}
async function verDocumentosAdmin(x,button){
 if(documentosAdminCargando)return;
 documentosAdminCargando=true;button.disabled=true;button.setAttribute('aria-busy','true');
 const spinner=document.createElement('span');spinner.className='loader';spinner.setAttribute('aria-hidden','true');button.append(spinner);
 try{
  const {documentos,revocados}=await api(`/api/admin/inscripciones/${x.id}/documentos`);
  const lista=$('adminDocumentosLista');lista.replaceChildren();
  const porTipo=new Map(documentos.map(doc=>[doc.tipo,doc]));
  const tiposRevocados=new Set(revocados||[]);
  let primerDocumento=null;
  for(const [tipo,etiqueta] of Object.entries(nombresDocumentos)){
   const doc=porTipo.get(tipo);
   const item=document.createElement('li');item.className='admin-documento-item';
   const datos=document.createElement('div');const titulo=document.createElement('strong');titulo.textContent=etiqueta;
   const detalle=document.createElement('small');detalle.textContent=doc
    ?`PDF · ${(doc.bytes/1024/1024).toLocaleString('es-MX',{maximumFractionDigits:1})} MB`
    :tiposRevocados.has(tipo)?'Revocado · PDF pendiente':'Sin PDF adjunto';
   if(!doc)detalle.className='admin-documento-pendiente';
   datos.append(titulo,detalle);
   const acciones=document.createElement('div');acciones.className='admin-documento-acciones';
   let marca=null;
   const reemplazar=document.createElement('button');reemplazar.type='button';reemplazar.className='admin-documento-reemplazar';
   reemplazar.textContent=doc?'Reemplazar PDF':'Adjuntar PDF';
   reemplazar.setAttribute('aria-label',`${doc?'Reemplazar':'Adjuntar'} ${etiqueta} de ${nombre(x)}`);
   const archivo=document.createElement('input');archivo.type='file';archivo.accept='application/pdf,.pdf';archivo.hidden=true;
   reemplazar.addEventListener('click',()=>archivo.click());
   archivo.addEventListener('change',()=>{const pdf=archivo.files?.[0];archivo.value='';if(pdf)reemplazarDocumentoAdmin(x,{tipo},pdf,button,Boolean(doc));});
   if(doc){
    if(!primerDocumento)primerDocumento={tipo,etiqueta};
    const ver=document.createElement('button');ver.type='button';ver.className='admin-documento-abrir';
    ver.textContent='Ver PDF';ver.dataset.verDocumento=tipo;ver.setAttribute('aria-pressed','false');
    ver.setAttribute('aria-label',`Ver ${etiqueta} de ${nombre(x)}`);
    ver.addEventListener('click',()=>mostrarDocumentoEnVisor(x,tipo,etiqueta));
    acciones.append(ver,reemplazar,archivo);
    marca=document.createElement('label');marca.className='admin-documento-marca';marca.htmlFor=`adminDocumentoMalo_${tipo}`;
    const check=document.createElement('input');check.type='checkbox';check.id=marca.htmlFor;check.dataset.documentoMalo=tipo;
    check.addEventListener('change',actualizarDocumentosMarcados);
    const texto=document.createElement('span');texto.textContent='Marcar como incorrecto';marca.append(check,texto);
   }else acciones.append(reemplazar,archivo);
   item.append(datos,acciones);if(marca)item.append(marca);lista.append(item);
  }
  documentosAdminActual={x,button};
  $('adminDocumentosObservacion').value='';actualizarDocumentosMarcados();
  $('adminDocumentosPersona').textContent=nombre(x);
  $('adminDocumentosDialog').showModal();
  if(primerDocumento)mostrarDocumentoEnVisor(x,primerDocumento.tipo,primerDocumento.etiqueta);
  else{$('adminDocumentoPreviewTitulo').textContent='Vista previa';$('adminDocumentoPreviewVacio').textContent='Este registro no tiene PDF adjuntos.';}
  iniciarRevisionEnVivo(x.id);
 }catch(e){terminarRevisionEnVivo(x.id);aviso(e.message,true);}
 finally{spinner.remove();button.disabled=false;button.removeAttribute('aria-busy');documentosAdminCargando=false;}
}
async function reemplazarDocumentoAdmin(x,doc,pdf,button,existe){
 const dialog=$('adminDocumentosDialog'),etiqueta=nombresDocumentos[doc.tipo];
 if(!/\.pdf$/i.test(pdf.name)||pdf.size<100||pdf.size>10*1024*1024){
  dialog.close();await Swal.fire({...estiloDialogo,showCancelButton:false,icon:'error',title:'PDF no válido',text:'Selecciona un PDF válido de hasta 10 MB.'});
  dialog.showModal();return;
 }
 dialog.close();
 const decision=await Swal.fire({...estiloDialogo,icon:'question',iconColor:'#BC955C',
  title:existe?'Reemplazar documento':'Adjuntar documento',
  text:existe?`Se sustituirá ${etiqueta} de ${nombre(x)} por «${pdf.name}». El PDF anterior se eliminará.${x.revisado?' El registro quedará pendiente de nueva revisión.':''}`
   :`Se adjuntará ${etiqueta} de ${nombre(x)} desde «${pdf.name}».${x.revisado?' El registro quedará pendiente de nueva revisión.':''}`,
  confirmButtonText:existe?'Sí, reemplazar PDF':'Sí, adjuntar PDF',showLoaderOnConfirm:true,
  preConfirm:async()=>{
   try{return await api(`/api/admin/inscripciones/${x.id}/documentos/${doc.tipo}`,{method:'PUT',headers:{'Content-Type':'application/pdf'},body:pdf});}
   catch(error){Swal.showValidationMessage(error.message);return false;}
  }});
 if(!decision.isConfirmed){dialog.showModal();return;}
 await cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,paginaInscritos);
 await verDocumentosAdmin(inscripciones.find(registro=>String(registro.id)===String(x.id))||{...x,revisado:false},button);
 if(dialog.open)$('adminDocumentosPersona').textContent=`${nombre(x)} · ${decision.value.agregado?'PDF adjuntado':'PDF reemplazado'}${existe&&!decision.value.archivo_anterior_eliminado?' · archivo anterior pendiente de limpieza':''}`;
}
async function revocarDocumentosMarcados(){
 const actual=documentosAdminActual;if(!actual)return;
 const {x,button}=actual;
 const tipos=[...$('adminDocumentosLista').querySelectorAll('input[data-documento-malo]:checked')].map(check=>check.dataset.documentoMalo);
 if(!tipos.length)return;
 const observacion=$('adminDocumentosObservacion').value.trim();
 if(observacion.length<5){
  const campo=$('adminDocumentosObservacion');campo.setCustomValidity('Escribe una observación de al menos 5 caracteres.');
  campo.reportValidity();campo.focus();return;
 }
 const dialog=$('adminDocumentosDialog');dialog.close();
 const decision=await Swal.fire({...estiloDialogo,icon:'warning',iconColor:'#BC955C',
  title:`Revocar ${tipos.length} documento${tipos.length===1?'':'s'}`,
  text:`Se quitarán los PDF marcados de ${nombre(x)} y se registrará la misma observación en cada uno. Los demás documentos no cambiarán.${x.revisado?' El registro se reabrirá para correcciones.':''}`,
  confirmButtonText:'Sí, revocar los marcados',showLoaderOnConfirm:true,
  preConfirm:async()=>{
   try{return await api(`/api/admin/inscripciones/${x.id}/documentos`,{method:'DELETE',body:JSON.stringify({tipos,observacion})});}
   catch(error){Swal.showValidationMessage(error.message);return false;}
  }});
 if(!decision.isConfirmed){dialog.showModal();return;}
 await cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,paginaInscritos);
 await verDocumentosAdmin(inscripciones.find(registro=>String(registro.id)===String(x.id))||{...x,revisado:false},button);
 if(dialog.open)$('adminDocumentosPersona').textContent=`${nombre(x)} · ${tipos.length} PDF revocado${tipos.length===1?'':'s'}${decision.value.archivos_pendientes?' · archivos físicos pendientes de limpieza':''}`;
}
$('adminDocumentosObservacion').addEventListener('input',e=>e.currentTarget.setCustomValidity(''));
$('adminDocumentosRevocar').addEventListener('click',()=>revocarDocumentosMarcados().catch(e=>aviso(e.message,true)));
$('adminDocumentosAprobar').addEventListener('click',async()=>{
 const actual=documentosAdminActual;if(!actual||actual.x.revisado||$('adminDocumentosAprobar').disabled)return;
 const dialog=$('adminDocumentosDialog');dialog.close();
 const aprobado=await cambiarRevision(actual.x,actual.button);
 if(!aprobado)dialog.showModal();
});
function botonAdjuntos(x){
 const button=document.createElement('button');button.type='button';button.className='registro-adjuntos';
 button.setAttribute('aria-label',`Gestionar documentos de ${nombre(x)} · ${x.documentos_count} PDF adjuntos`);
 const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
 icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor');
 icon.setAttribute('stroke-width','1.8');icon.setAttribute('stroke-linecap','round');icon.setAttribute('stroke-linejoin','round');icon.setAttribute('aria-hidden','true');
 const path=document.createElementNS('http://www.w3.org/2000/svg','path');
 path.setAttribute('d','m21.4 11.6-8.6 8.6a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l8-8');
 icon.append(path);const count=document.createElement('span');count.textContent=String(x.documentos_count);
 button.append(icon,count);button.addEventListener('click',()=>verDocumentosAdmin(x,button));return button;
}
async function cambiarRevision(x,button){
 const aprobar=!x.revisado;
 const decision=await Swal.fire({...estiloDialogo,
  title:aprobar?'Aprobar revisión del registro':'Reabrir registro para correcciones',
  text:aprobar?`Confirma que revisaste la ficha y los PDF de ${nombre(x)}. Al aprobar, la persona ya no podrá modificar este registro y entrará en el corte final por fecha de aprobación.`:`Al reabrir el registro de ${nombre(x)}, la persona podrá actualizar sus datos y documentos. Saldrá de los cortes finales pendientes hasta que lo apruebes otra vez.`,
  icon:aprobar?'question':'warning',iconColor:'#BC955C',confirmButtonText:aprobar?'Aprobar y cerrar':'Reabrir registro'});
 if(!decision.isConfirmed)return false;
 botonCargando(button,true,'Guardando...');
 try{
  await api(`/api/admin/inscripciones/${x.id}/revision`,{method:'PATCH',body:JSON.stringify({revisado:aprobar})});
  await cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,paginaInscritos);
  aviso(aprobar?'Registro aprobado y cerrado para edición.':'Registro reabierto para correcciones.');
  return true;
 }catch(e){aviso(e.message,true);return false;}finally{if(button.isConnected)botonCargando(button,false);}
}
function renderInscritos(){
 const {col,dir}=ordenInscritos;
 const body=$('tablaInscritos');body.replaceChildren();
 const accionesRevision={APROBAR_REVISION:'aprobó la revisión',REABRIR_REVISION:'reabrió la revisión',
  REVOCAR_DOCUMENTO:'revocó un PDF',REEMPLAZAR_DOCUMENTO:'reemplazó un PDF',AGREGAR_DOCUMENTO:'adjuntó un PDF'};
 for(const x of inscripciones){let tr=document.createElement('tr');
   const persona=celda(tr,nombre(x));
   if(x.ultima_revision_accion){
    const leyenda=document.createElement('small');leyenda.className='registro-ultima-revision';
    const quien=x.ultimo_admin_nombre?.trim()||'Administración';
    leyenda.textContent=x.revisado?`Revisado por ${quien}`:
     `Última acción: ${quien} · ${accionesRevision[x.ultima_revision_accion]||'revisó el registro'}`;
    if(x.ultimo_admin_id){
     const marcador=document.createElement('span');marcador.className='registro-revisor-historico';
     marcador.style.setProperty('--marca-color',colorRevisor(x.ultimo_admin_id));
     marcador.textContent=inicialesRevisor(quien);marcador.setAttribute('aria-hidden','true');
     leyenda.prepend(marcador);
    }
    if(x.ultima_revision_en)leyenda.title=new Date(x.ultima_revision_en).toLocaleString('es-MX');
    persona.append(leyenda);
   }
   const enVivo=document.createElement('div');enVivo.className='registro-presencia';enVivo.dataset.presenciaRegistro=String(x.id);persona.append(enVivo);
   celda(tr,x.curp_mascarada);celda(tr,String(x.distrito_numero).padStart(2,'0'));
   celda(tr,x.seccion_electoral);celda(tr,nombre(x,'referente_'));celda(tr,x.invitador_nombre);
   celda(tr,new Date(x.creado_en).toLocaleString('es-MX',{timeZone:'America/Mexico_City'}));
   celda(tr,String(x.documentos_count));
   const acciones=celda(tr,'');const ver=botonAccion('Ver','view',e=>verFichaAdmin(x,e.currentTarget));
   ver.setAttribute('aria-label',`Ver ficha curricular de ${nombre(x)}`);
   const eliminar=botonAccion('Eliminar','delete',()=>eliminarInscripcion(x).catch(e=>aviso(e.message,true)));
   eliminar.setAttribute('aria-label',`Eliminar inscripción de ${nombre(x)}`);
   const grupo=document.createElement('div');grupo.className='registro-acciones';grupo.append(ver);
   if(Number(x.documentos_count)>0||x.version_captura)grupo.append(botonAdjuntos(x));
   {
    const revision=document.createElement('button');revision.type='button';revision.className='registro-revision';
    revision.textContent=x.revisado?'✓ Revisado':Number(x.documentos_count)>0?'✓ Revisar':'✓ Pendiente';revision.setAttribute('aria-pressed',String(Boolean(x.revisado)));
    revision.disabled=!x.revisado&&Number(x.documentos_count)===0;
    if(revision.disabled)revision.title='Aún no tiene documentos PDF para revisar.';
    revision.setAttribute('aria-label',`${x.revisado?'Reabrir revisión':'Aprobar revisión'} de ${nombre(x)}`);
    revision.addEventListener('click',()=>cambiarRevision(x,revision));grupo.append(revision);
   }
   grupo.append(eliminar);acciones.append(grupo);body.append(tr);}
 if(!inscripciones.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=9;td.className='p-4 text-center text-slate-500';td.textContent=$('buscarInscritos').value.trim()||$('inscritosFechaDesde').value||$('inscritosFechaHasta').value||$('inscritosDocumentos').value!==''||$('inscritosTipoDocumento').value?'No se encontraron registros con estos filtros.':'No hay inscripciones para mostrar.';tr.append(td);body.append(tr);}
 document.querySelectorAll('#contenedorInscritos th[data-col]').forEach(th=>{
  const active=th.dataset.col===col;
  if(active)th.setAttribute('aria-sort',dir==='asc'?'ascending':'descending');else th.removeAttribute('aria-sort');
  th.querySelector('span').textContent=active?(dir==='asc'?'↑':'↓'):'↕';
 });
 const contenedor=$('contenedorInscritos');
 contenedor.scrollTop=0;contenedor.scrollLeft=0;
 renderPresencia();
}
document.querySelectorAll('#contenedorInscritos th[data-col] button').forEach(button=>{button.setAttribute('aria-description','Ordenable');button.addEventListener('click',()=>{
 const col=button.closest('th').dataset.col;
 ordenInscritos={col,dir:ordenInscritos.col===col?(ordenInscritos.dir==='asc'?'desc':'asc'):(col==='documentos_count'?'desc':'asc')};
 cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,1);
});});
$('verTodas').addEventListener('click',()=>{clearTimeout(temporizadorBusquedaInscritos);reiniciarFiltrosInscritos();cargarInscritos();});
$('buscarInscritosForm').addEventListener('submit',event=>{
 event.preventDefault();clearTimeout(temporizadorBusquedaInscritos);
 if(!validarFiltrosInscritos())return;
 cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,1).catch(err=>aviso(err.message,true));
});
for(const id of ['inscritosFechaDesde','inscritosFechaHasta'])$(id).addEventListener('input',()=>$('inscritosFechaHasta').setCustomValidity(''));
$('inscritosTipoDocumento').addEventListener('change',actualizarEstadoDocumento);
actualizarEstadoDocumento();
$('buscarInscritos').addEventListener('input',()=>{
 clearTimeout(temporizadorBusquedaInscritos);++solicitudInscritos;
 $('inscritosAnterior').disabled=true;$('inscritosSiguiente').disabled=true;
 $('estadoInscritos').textContent='Buscando registros…';
 temporizadorBusquedaInscritos=setTimeout(()=>cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,1).catch(err=>aviso(err.message,true)),350);
});
$('limpiarBusquedaInscritos').addEventListener('click',()=>{
 clearTimeout(temporizadorBusquedaInscritos);reiniciarFiltrosInscritos();
 cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,1).catch(err=>aviso(err.message,true));
 $('buscarInscritos').focus();
});
$('inscritosAnterior').addEventListener('click',()=>cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,paginaInscritos-1));
$('inscritosSiguiente').addEventListener('click',()=>cargarInscritos(filtroInscritos.id,filtroInscritos.etiqueta,paginaInscritos+1));
$('invitarForm').addEventListener('submit',async e=>{
 e.preventDefault();if(generandoInvitacion||!e.target.reportValidity())return;generandoInvitacion=true;botonCargando($('generarInvitacion'),true,'Generando...');try{
  const j=await api('/api/admin/invitaciones',{method:'POST',body:JSON.stringify(obj(e.target))});
  const box=$('enlaceCreado');box.replaceChildren();const label=document.createElement('p');label.textContent='Copia el enlace y el código. También puedes consultar el código en Métricas y reportes.';
  const a=document.createElement('a');a.href=j.url;a.textContent=j.url;a.className='block font-semibold text-guinda underline my-3';a.rel='noreferrer';
  const code=document.createElement('div');code.className='font-mono font-extrabold text-lg';code.textContent='Código: '+j.codigo_invitacion;
  box.append(label,a,code);await cargarAdmin();aviso('Invitación generada correctamente.');
 }catch(err){aviso(err.message,true);}finally{generandoInvitacion=false;botonCargando($('generarInvitacion'),false);}
});
(async()=>{
 if(esConfirmacion){view('confirmacionVista',true);return;}
 if(esUrlPublicaFija){view('inviteDisabledVista',true);return;}
 if(tokenInvitacion){await inicioPublico();return;}
 try{
  const r=await api('/api/auth/estado');
  if(r.tipo==='admin'){mostrarAdmin(r.usuario);await cargarAdmin();}
  else if(r.tipo==='responsable'){mostrarResponsable(r.responsable);await cargarMisRegistros();}
  else view('loginVista',true);
 }catch(e){if(sesionActiva)aviso(e.message,true);else view('loginVista',true);}
})();
