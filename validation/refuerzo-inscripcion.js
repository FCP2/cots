'use strict';
const {z}=require('zod');

const optional=(max)=>z.string().trim().max(max).default('');
const year=z.string().trim().regex(/^(?:|(?:19|20)\d{2})$/).default('');
const refuerzoBase=z.object({
 fecha_nacimiento:z.string().trim().regex(/^(?:|\d{4}-\d{2}-\d{2})$/).default('').refine(v=>!v||(!Number.isNaN(Date.parse(`${v}T12:00:00Z`))&&new Date(`${v}T12:00:00Z`).toISOString().slice(0,10)===v&&v<=new Date().toISOString().slice(0,10))),
 sexo:z.enum(['','Mujer','Hombre','Otro','Prefiero no decir']).default(''),
 nacionalidad:optional(100),calle:optional(150),
 numero_exterior:z.string().trim().min(1).max(20),numero_interior:optional(20),
 colonia:optional(150),codigo_postal:z.string().trim().regex(/^(?:|\d{5})$/).default(''),
 municipio:optional(120),estado:optional(120),
 clave_elector:z.string().trim().toUpperCase().regex(/^(?:|[A-Z0-9]{18})$/).default(''),
 anio_registro_ine:year,anio_vencimiento_ine:year,lugar_nacimiento:optional(150),
 telefono_fijo:z.string().trim().regex(/^(?:|\d{10})$/).default(''),
 facebook:optional(200),instagram:optional(200),twitter:optional(200),tiktok:optional(200),
 banco:z.string().trim().min(1).max(120),
 clabe_interbancaria:z.string().trim().regex(/^\d{18}$/),
 cuenta_bancaria:z.string().trim().regex(/^\d{6,20}$/),
 sucursal_bancaria:optional(120),
 entidad_ine:z.string().trim().min(1).max(120),
 titular:z.string().trim().min(1).max(200)
}).strict();
const validarVencimiento=v=>!v.anio_registro_ine||!v.anio_vencimiento_ine||Number(v.anio_vencimiento_ine)>=Number(v.anio_registro_ine);
const refuerzoSchema=refuerzoBase.refine(validarVencimiento,{path:['anio_vencimiento_ine']});
const refuerzoActualizacionSchema=refuerzoBase.extend({
 banco:optional(120),
 clabe_interbancaria:z.string().trim().regex(/^(?:|\d{18})$/).default(''),
 cuenta_bancaria:z.string().trim().regex(/^(?:|\d{6,20})$/).default(''),
 titular:optional(200)
}).refine(validarVencimiento,{path:['anio_vencimiento_ine']})
 .refine(v=>![v.banco,v.clabe_interbancaria,v.cuenta_bancaria,v.sucursal_bancaria,v.titular].some(Boolean)
  ||Boolean(v.banco&&v.clabe_interbancaria&&v.cuenta_bancaria&&v.titular),{path:['banco']});

module.exports={refuerzoSchema,refuerzoActualizacionSchema};
