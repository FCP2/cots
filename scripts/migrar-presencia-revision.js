'use strict';
require('dotenv').config();
const fs=require('node:fs/promises');
const path=require('node:path');
const {pool}=require('../config/database');
(async()=>{
 const sql=await fs.readFile(path.join(__dirname,'../database/18_presencia_revision.sql'),'utf8');
 await pool.query(sql);
 console.log('Presencia de revisión lista. No se modificaron inscripciones ni documentos.');
})().catch(error=>{console.error('Error al migrar presencia:',error.message);process.exitCode=1;}).finally(()=>pool.end());
