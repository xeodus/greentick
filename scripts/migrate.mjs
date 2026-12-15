import {Pool} from '@neondatabase/serverless';
import {readFileSync} from 'node:fs';
if(!process.env.GT_MIGRATION_URL)throw Error('Set GT_MIGRATION_URL for the dedicated demo database.');
const pool=new Pool({connectionString:process.env.GT_MIGRATION_URL});
try{await pool.query(readFileSync(new URL('../judge/001.sql',import.meta.url),'utf8'))}
catch{console.error('Demo migration failed. Check database access and schema.');process.exitCode=1}
finally{await pool.end()}
