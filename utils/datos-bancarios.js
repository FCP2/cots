'use strict';
const crypto=require('node:crypto');

function key(){
 const value=process.env.DATA_ENCRYPTION_KEY;
 if(/^[0-9a-f]{64}$/i.test(value||''))return Buffer.from(value,'hex');
 const invitation=process.env.INVITATION_CODE_KEY;
 if(/^[0-9a-f]{64}$/i.test(invitation||''))return Buffer.from(crypto.hkdfSync('sha256',Buffer.from(invitation,'hex'),Buffer.alloc(0),Buffer.from('cots-datos-bancarios-v1'),32));
 throw new Error('Configura DATA_ENCRYPTION_KEY o INVITATION_CODE_KEY con 64 caracteres hexadecimales.');
}
function cifrarDatosBancarios({banco,clabe_interbancaria,cuenta_bancaria,sucursal_bancaria,titular}){
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);
 const plaintext=JSON.stringify({banco,clabe_interbancaria,cuenta_bancaria,sucursal_bancaria,titular});
 const encrypted=Buffer.concat([cipher.update(plaintext,'utf8'),cipher.final()]);
 return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${encrypted.toString('base64')}`;
}
function descifrarDatosBancarios(value){
 const [version,iv,tag,data]=String(value).split(':');
 if(version!=='v1'||!iv||!tag||!data)throw new Error('Formato de datos bancarios desconocido.');
 const decipher=crypto.createDecipheriv('aes-256-gcm',key(),Buffer.from(iv,'base64'));
 decipher.setAuthTag(Buffer.from(tag,'base64'));
 return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data,'base64')),decipher.final()]).toString('utf8'));
}
module.exports={cifrarDatosBancarios,descifrarDatosBancarios};
