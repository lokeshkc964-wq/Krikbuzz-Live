import {AsyncLocalStorage} from 'node:async_hooks';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

// One queue per process. Nested queries inside a transaction use its connection.
export async function openStorage(dir) {
  const url=process.env.DATABASE_URL;
  if(!url && process.env.REQUIRE_POSTGRES==='1') throw Error('DATABASE_URL required');
  const context=new AsyncLocalStorage();
  let tail=Promise.resolve(), execute, close;
  function serial(fn) {
    if(context.getStore()?.active)return fn();
    const run=tail.then(async()=>{
      const scope={active:true};
      try{return await context.run(scope,fn);}finally{scope.active=false;}
    });
    tail=run.catch(()=>{});
    return run;
  }
  if(!url){
    mkdirSync(dir,{recursive:true});
    const file=new DatabaseSync(join(dir,'match.sqlite'));
    execute=async(sql,params,mode)=>{
      if(mode==='exec')return file.exec(sql);
      return file.prepare(sql)[mode](...params);
    };
    close=()=>file.close();
  }else{
    const {Client,types}=await import('pg');
    types.setTypeParser(20,Number);
    const uri=new URL(url);
    if(!['postgres:','postgresql:'].includes(uri.protocol))throw Error('Expected PostgreSQL URL');
    const local=['localhost','127.0.0.1','[::1]'].includes(uri.hostname);
    const schema=local && process.env.KRIK_TEST_SCHEMA || 'krikbuzz';
    if(!/^(krikbuzz|test_[a-f0-9]{20})$/.test(schema))throw Error('Invalid schema');
    // Parse credentials explicitly. URL query options cannot disable certificate checks.
    const client=new Client({host:uri.hostname.replace(/^\[|\]$/g,''),port:Number(uri.port||5432),
      user:decodeURIComponent(uri.username),password:process.env.DATABASE_PASSWORD||decodeURIComponent(uri.password),
      database:decodeURIComponent(uri.pathname.slice(1))||'postgres',connectionTimeoutMillis:15000,
      ssl:local?false:{rejectUnauthorized:true,...(process.env.DATABASE_CA?{ca:process.env.DATABASE_CA.replaceAll('\\n','\n')}:{})},
      keepAlive:true});
    client.on('error',()=>{console.error('PostgreSQL disconnected. Restart required.');process.exit(1);});
    await client.connect();
    await client.query('CREATE SCHEMA IF NOT EXISTS '+schema+'; REVOKE ALL ON SCHEMA '+schema+' FROM PUBLIC; SET search_path TO '+schema+'; SET statement_timeout TO 15000');
    execute=async(sql,params,mode)=>{
      let index=0;
      const chat=sql.startsWith('INSERT INTO chat(');
      sql=sql.replace(/PRAGMA [^;]+;/g,'').replace('BEGIN IMMEDIATE','BEGIN')
        .replace('id INTEGER PRIMARY KEY AUTOINCREMENT','id SERIAL PRIMARY KEY')
        .replace('created INTEGER','created BIGINT').replace('(at INTEGER','(at BIGINT')
        .replace(/json_extract\(body,'\$\.(cycle|innings|over)'\)/g,"((body::jsonb->>'$1')::integer)")
        .replace('AS userId','AS "userId"')
        .replace('INSERT OR REPLACE INTO summaries VALUES(?,?,?)','INSERT INTO summaries VALUES(?,?,?) ON CONFLICT(cycle,innings) DO UPDATE SET body=excluded.body')
        .replace("json_set(body, '$.source', ?, '$.commentary', ?)","(body::jsonb || jsonb_build_object('source',?::text,'commentary',?::text))::text")
        .replace(/\?/g,()=>'$'+(++index));
      if(chat)sql+=' RETURNING id';
      const result=await client.query(sql,params);
      if(mode==='get')return result.rows[0];
      if(mode==='all')return result.rows;
      if(mode==='run')return {lastInsertRowid:result.rows[0]?.id,changes:result.rowCount};
    };
    close=()=>client.end();
  }
  const query=(sql,args,mode)=>serial(()=>execute(sql,args,mode));
  return {serial,postgres:!!url,close:()=>serial(close),exec:sql=>query(sql,[],'exec'),
    prepare:sql=>Object.fromEntries(['get','all','run'].map(mode=>[mode,(...args)=>query(sql,args,mode)]))};
}
