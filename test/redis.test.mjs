import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

async function waitFor(check,timeout=8000){
  const until=Date.now()+timeout;
  while(!await check()){
    if(Date.now()>until)throw Error('Timed out waiting for relay');
    await sleep(5);
  }
}
const redis=process.env.TEST_REDIS_URL||'redis://127.0.0.1:6379';
test('Redis delivers to two instances, replays in order and detects publisher loss',
  {timeout:35000},async t=>{
  assert.equal(new URL(redis).hostname,'127.0.0.1','Use disposable loopback Redis');
  const dir=await mkdtemp(join(tmpdir(),'krikbuzz-hub-'));
  const children=[],sockets=[],channel='test:'+randomUUID();
  async function stop(child){
    if(child.exitCode!==null||child.signalCode)return;
    const done=once(child,'exit');child.kill();await done;
  }
  t.after(async()=>{
    for(const socket of sockets)socket.close();
    await Promise.all(children.map(stop));
    await rm(dir,{recursive:true,force:true});
  });
  async function start(script,primary=''){
    const child=spawn(process.execPath,[script],{env:{
      PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,PORT:'0',DATA_DIR:dir,
      DISABLE_SIMULATOR:'1',ADMIN_EMAIL:'admin@test.example',ADMIN_PASSWORD:'long-test-secret-password',
      PRIMARY_URL:primary,REDIS_URL:redis,REDIS_CHANNEL:channel
    },stdio:['ignore','pipe','pipe']});
    children.push(child);
    let port;
    child.stdout.on('data',b=>{port ||= String(b).match(/listening on (\d+)/)?.[1];});
    child.stderr.on('data',b=>t.diagnostic(String(b).slice(0,160)));
    await waitFor(()=>port);
    return 'http://127.0.0.1:'+port;
  }
  const primary=await start('server-mobile.mjs'),hub=await start('redis-hub.mjs',primary);
  await waitFor(async()=>(await fetch(hub+'/api/health')).ok);
  async function connect(base,since){
    const socket=new WebSocket(base.replace('http:','ws:')+'/ws?matchId=demo&report=1&since='+since);
    sockets.push(socket);
    const events=[];
    socket.onmessage=e=>events.push(JSON.parse(e.data));
    await waitFor(()=>events.some(e=>e.type==='caught-up'));
    return {socket,events,seq:()=>events.filter(e=>e.type==='ball').map(e=>e.seq)};
  }
  async function post(base,path,data,token){
    const r=await fetch(base+'/api/'+path,{method:'POST',body:JSON.stringify(data),
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})}});
    assert.ok(r.ok,path+' '+r.status);
    return r.json();
  }
  const admin=await post(hub,'auth/login',{email:'admin@test.example',password:'long-test-secret-password'});
  const ball=()=>post(primary,'matches/demo/simulate',{legal:true,runs:1},admin.token);
  const fans=await Promise.all(Array.from({length:50},(_,i)=>connect(i<25?primary:hub,0)));
  const times=[];
  for(let seq=1;seq<=6;seq++){
    const begin=performance.now();
    await ball();
    await waitFor(()=>fans.every(f=>f.seq().at(-1)===seq),1000);
    times.push(performance.now()-begin);
  }
  const peak=Math.max(...times);
  t.diagnostic('Six local deliveries to 50 clients, slowest trigger to all '+peak.toFixed(1)+' ms');
  assert.ok(peak<1000);
  const fan=await post(primary,'auth/signup',{name:'Fan',email:'fan@test.example',password:'goodpassword'});
  await post(hub,'matches/demo/chat',{text:'Great cricket'},fan.token);
  await waitFor(()=>fans.every(f=>f.events.some(e=>e.type==='chat'&&e.message.text==='Great cricket')));
  fans.pop().socket.close();
  for(let i=0;i<5;i++)await ball();
  const back=await connect(hub,6);
  assert.deepEqual(back.seq(),[7,8,9,10,11]);
  await ball();
  await waitFor(()=>back.seq().includes(12)&&fans.every(f=>f.seq().includes(12)));
  for(const f of fans)assert.deepEqual(f.seq(),Array.from({length:12},(_,i)=>i+1));
  assert.deepEqual(back.seq(),[7,8,9,10,11,12]);
  // Cross the 64-row page boundary and resume live delivery.
  for(let i=0;i<54;i++)await ball();
  const late=await connect(hub,0);
  await ball();
  await waitFor(()=>late.seq().includes(67));
  assert.deepEqual(late.seq(),Array.from({length:67},(_,i)=>i+1));
  await stop(children[0]);
  await waitFor(()=>back.socket.readyState===WebSocket.CLOSED,11000);
  assert.equal((await fetch(hub+'/api/health')).status,503);
});
