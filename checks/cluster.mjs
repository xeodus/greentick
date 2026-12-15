import EmbeddedPostgres from 'embedded-postgres';
import {mkdtempSync,readFileSync} from 'node:fs';
import {randomBytes,randomInt} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import pg from 'pg';

export async function cluster(check){
 const port=randomInt(41000,50000),password=randomBytes(24).toString('hex');
 const db=new EmbeddedPostgres({databaseDir:mkdtempSync(join(tmpdir(),'gt-pg-')),port,password,user:'postgres',
  persistent:false,autoRehydrateSymlinks:true,onLog:()=>{},postgresFlags:['-h','127.0.0.1']});
 await db.initialise();
 await db.start();
 const pool=new pg.Pool({port,host:'127.0.0.1',user:'postgres',password,database:'postgres'});
 try{
  await pool.query(readFileSync('judge/001.sql','utf8'));
  await check(pool);
 }finally{await pool.end();await db.stop()}
}
