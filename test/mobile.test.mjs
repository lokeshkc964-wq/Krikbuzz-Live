if(process.env.TEST_DATABASE_URL && new URL(process.env.TEST_DATABASE_URL).hostname!=="127.0.0.1") throw Error("Use a disposable local PostgreSQL test database");
import {createHash} from "node:crypto";
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function start(dir,simulator=false,provider={}){const child=spawn(process.execPath,['server-mobile.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,REDIS_URL:"",DATABASE_URL:process.env.TEST_DATABASE_URL||'',REQUIRE_POSTGRES:'0',DATABASE_PASSWORD:'',KRIK_TEST_SCHEMA:'test_'+createHash('sha256').update(dir).digest('hex').slice(0,20),DATA_DIR:dir,PORT:'0',DISABLE_SIMULATOR:simulator?'0':'1',ADMIN_EMAIL:'admin@test.example',ADMIN_PASSWORD:'long-test-secret-password',LLM_URL:'',LLM_MODEL:'',LLM_API_KEY:'',...provider},stdio:['ignore','pipe','pipe']});let logs='';const port=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Startup timeout '+logs)),7000);child.stdout.on('data',c=>{logs+=c;const m=logs.match(/listening on (\d+)/);if(m){clearTimeout(timeout);resolve(Number(m[1]));}});child.stderr.on('data',c=>logs+=c);child.once('exit',()=>{clearTimeout(timeout);reject(Error('Server stopped '+logs));});});return {child,base:'http://127.0.0.1:'+port,ws:'ws://127.0.0.1:'+port};}
async function request(base,path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,json:await r.json()};}
function openWS(ws,since){return new Promise((resolve,reject)=>{const w=new WebSocket(ws+'/ws?matchId=demo&since='+since),received=[];w.addEventListener('message',e=>received.push(JSON.parse(e.data)));w.addEventListener('open',()=>resolve({w,received}),{once:true});w.addEventListener('error',reject,{once:true});});}
async function waitFor(fn,ms=1500){const t=Date.now();while(!fn()){if(Date.now()-t>ms)throw Error('Timeout waiting for condition');await sleep(5);}}
async function stop(child){if(child.exitCode!==null)return;child.kill('SIGTERM');await once(child,'exit');}
test('HEAD monitoring matches GET headers for the homepage and health endpoint',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'krikbuzz-head-'));
  let app;
  t.after(async()=>{if(app)await stop(app.child);await rm(dir,{recursive:true,force:true});});
  app=await start(dir);
  for(const path of ['/','/api/health']){
    const get=await fetch(app.base+path);
    const head=await fetch(app.base+path,{method:'HEAD'});
    assert.equal(get.status,200);
    assert.equal(head.status,200);
    for(const name of ['content-type','cache-control','x-content-type-options'])
      assert.equal(head.headers.get(name),get.headers.get(name));
    assert.equal(await head.text(),'');
    if(path==='/')assert.match(await get.text(),/Krikbuzz/i);
    else assert.deepEqual(await get.json(),{status:'ok'});
  }
  assert.equal((await fetch(app.base+'/missing',{method:'HEAD'})).status,404);
});

test('full contract, auth, score integrity, prediction settlement, chat and 50-client fanout/replay',async t=>{
const dir=await mkdtemp(join(tmpdir(),'krikbuzz-test-'));let app;const sockets=[];
t.after(async()=>{for(const w of sockets)w.close();if(app)await stop(app.child);await rm(dir,{recursive:true,force:true});});
app=await start(dir);
const req=(path,b,token)=>request(app.base,path,b,token);
assert.deepEqual(await req('/api/health'),{status:200,json:{status:'ok'}});
const fan=await req('/api/auth/signup',{name:'Loki',email:'fan@test.example',password:'goodpassword',role:'admin'});assert.equal(fan.status,201);assert.equal(fan.json.user.role,'fan');
const login=await req('/api/auth/login',{email:'fan@test.example',password:'goodpassword'});assert.equal(login.status,200);
const admin=await req('/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'});assert.equal(admin.json.user.role,'admin');
const F=fan.json.token,A=admin.json.token;
assert.equal((await req('/api/matches/demo/simulate',{},F)).status,403);assert.equal((await req('/api/matches/demo/simulate',{})).status,401);
let p=await req('/api/matches/demo/predictions',{innings:1,over:1,bucket:'6-10'},F);assert.equal(p.status,201);
assert.equal((await req('/api/matches/demo/predictions',{innings:1,over:1,bucket:'0-5'},F)).status,409);
const extra=await req('/api/matches/demo/simulate',{runs:1,legal:false,extra:'wide'},A);assert.equal(extra.json.ball.score.legalBalls,0);assert.equal(extra.json.ball.score.runs,1);
const second=await req('/api/auth/signup',{name:'Other',email:'other@test.example',password:'goodpassword'});assert.equal((await req('/api/matches/demo/predictions',{innings:1,over:1,bucket:'0-5'},second.json.token)).status,409);
await req('/api/matches/demo/predictions',{innings:1,over:2,bucket:'0-5'},F);
for(let i=0;i<6;i++){const r=await req('/api/matches/demo/simulate',{runs:1,legal:true},A);assert.equal(r.status,200);}
let match=(await req('/api/matches')).json.matches[0];assert.equal(match.scores[0].legalBalls,6);assert.equal(match.scores[0].runs,7);
let leaders=(await req('/api/matches/demo/leaderboard')).json.leaderboard;assert.equal(leaders[0].points,10);
assert.equal((await req('/api/matches/demo/chat',{text:'You are an idiot'},F)).status,422);
for(let i=0;i<4;i++)assert.equal((await req('/api/matches/demo/chat',{text:'Great cricket '+i},F)).status,201);
assert.equal((await req('/api/matches/demo/chat',{text:'Another message'},F)).status,429);
assert.match((await req('/api/matches/demo/ask',{question:'Who is the top scorer?'})).json.answer,/runs/);
assert.match((await req('/api/matches/demo/ask',{question:'What is tomorrow’s weather?'})).json.answer,/cannot answer/);
const since=match.seq;
const clients=await Promise.all(Array.from({length:50},()=>openWS(app.ws,since)));for(const c of clients)sockets.push(c.w);
const started=performance.now();const live=await req('/api/matches/demo/simulate',{runs:4,legal:true},A);assert.equal(live.status,200);const next=live.json.ball.seq;
await waitFor(()=>clients.every(c=>c.received.some(b=>b.type==='ball'&&b.seq===next)),1000);
const elapsed=performance.now()-started;assert.ok(elapsed<1000);t.diagnostic('50-client local fan-out observed in '+elapsed.toFixed(1)+' ms (HTTP trigger to all client receipts)');
for(let i=0;i<3;i++)await req('/api/matches/demo/simulate',{runs:0,legal:true},A);
const replay=await openWS(app.ws,since);sockets.push(replay.w);await waitFor(()=>replay.received.filter(x=>x.type==='ball').length===4);
assert.deepEqual(replay.received.filter(x=>x.type==='ball').map(x=>x.seq),[since+1,since+2,since+3,since+4]);assert.deepEqual((await req('/api/matches/demo/balls?since='+since)).json.balls.map(x=>x.seq),[since+1,since+2,since+3,since+4]);
await stop(app.child);app=await start(dir);assert.equal((await req('/api/matches')).json.matches[0].seq,since+4);assert.equal((await req('/api/matches/demo/chat')).json.messages.length,4);assert.equal((await req('/api/matches/demo/leaderboard')).json.leaderboard[0].points,10);
});
test('automatic simulator emits a ball within three seconds',async t=>{const dir=await mkdtemp(join(tmpdir(),'krikbuzz-sim-'));const app=await start(dir,true);t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true});});const c=await openWS(app.ws,0);t.after(()=>c.w.close());await waitFor(()=>c.received.some(x=>x.type==='ball'),2900);assert.equal(c.received.find(x=>x.type==='ball').seq,1);});
test('innings completion, adjacent prediction score, match loop and static assets',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'krikbuzz-end-'));const app=await start(dir);t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true});});
 const req=(p,b,a)=>request(app.base,p,b,a);
 const A=(await req('/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
 const F=(await req('/api/auth/signup',{email:'fan2@test.example',name:'Test',password:'testpassword'})).json.token;
 await req('/api/matches/demo/predictions',{innings:1,over:1,bucket:'0-5'},F);
 for(let i=0;i<6;i++)await req('/api/matches/demo/simulate',{runs:1,legal:true},A);
 assert.equal((await req('/api/matches/demo/leaderboard')).json.leaderboard[0].points,3);
 for(let i=0;i<10;i++)await req('/api/matches/demo/simulate',{runs:0,legal:true,wicket:true},A);
 let match=(await req('/api/matches')).json.matches[0];
 assert.equal(match.innings,2);assert.equal(match.target,7);assert.equal(match.scores[0].wickets,10);
 await req('/api/matches/demo/simulate',{runs:6,legal:true},A);await req('/api/matches/demo/simulate',{runs:1,legal:true},A);
 match=(await req('/api/matches')).json.matches[0];assert.equal(match.status,'complete');assert.match(match.result,/Mumbai Tides win/);
 const prev=match.seq;
 const next=(await req('/api/matches/demo/simulate',{runs:0,legal:true},A)).json.ball;
 assert.equal(next.seq,prev+1);assert.equal(next.cycle,2);assert.equal(next.innings,1);
 for(const path of ['/','/style.css','/app.js','/manifest.json','/sw.js','/icon.svg'])assert.equal((await fetch(app.base+path)).status,200,path);
});
test('history pages, filters and reconnect acknowledgement',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'history-'));const app=await start(dir);
 t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true})});
 const A=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
 const base='/api/matches/demo/';
 for(let i=0;i<48;i++)await request(app.base,base+'simulate',{runs:1,legal:true},A);
 const page=async q=>(await request(app.base,base+'history?'+q)).json;
 const one=await page('cycle=1');assert.equal(one.more,true);assert.equal(one.balls.length,40);
 assert.equal((await page('before=9')).balls.length,8);
 assert.deepEqual((await page('cycle=1&innings=1&over=2&from=8&to=11')).balls.map(b=>b.seq),[11,10,9,8]);
 const socket=new WebSocket(app.ws+'/ws?matchId=demo&since=15&report=1');
 const events=[];socket.onmessage=e=>events.push(JSON.parse(e.data));
 await waitFor(()=>events.length===34);
 assert.deepEqual(events.pop(),{type:'caught-up',since:15,through:48});
 assert.deepEqual(events.map(b=>b.seq),Array.from({length:33},(_,i)=>16+i));socket.close()
});
test('per-over runs, extras and partnership survive restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'stats-'));let app=await start(dir);
 t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true})});
 const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
 const play=async body=>(await request(app.base,'/api/matches/demo/simulate',body,token)).json.ball.state.scores[0].analysis;
 await play({legal:false,runs:1,extra:'wide'});
 const before=await play({legal:true,runs:4});
 assert.equal(before.standRuns,5);assert.equal(before.standBalls,1);
 const after=await play({legal:true,runs:0,wicket:true});
 assert.equal(after.standRuns,0);assert.equal(after.standBalls,0);
 for(let j=0;j<4;j++)await play({legal:true,runs:0});
 const result=await play({legal:true,runs:2});
 assert.deepEqual(result,{overs:[{runs:5,wickets:1,legalBalls:6},{runs:2,wickets:0,legalBalls:1}],standRuns:2,standBalls:5,extras:1});
 await stop(app.child);app=await start(dir);
 assert.deepEqual((await request(app.base,'/api/matches')).json.matches[0].scores[0].analysis,result);
});
test('natural match questions without Groq across changes of strike and innings',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qa-'));const app=await start(dir);
 t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true})});
 const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
 const ask=async question=>(await request(app.base,'/api/matches/demo/ask',{question})).json.answer;
 const play=async (runs,wicket=false)=>request(app.base,'/api/matches/demo/simulate',{legal:true,runs,wicket},token);
 await play(1);
 assert.match(await ask('Who is batting currently?'),/K. Patel 0 \(0\) is on strike.*A. Rao 1 \(1\)/);
 for(const q of ['who is top Runner','Who scored the most runs?','Who is the highest run scorer?','Who is the top scorer?'])assert.match(await ask(q),/A. Rao is the top scorer/);
 const chase='How many runs are required to win?';
 assert.match(await ask(chase),/after the first innings/);
 await play(0,true);
 assert.match(await ask('Who’s batting now?'),/R. Menon/);
 for(let k=1;k<10;k++)await play(0,true);
 assert.match(await ask('Who is batting currently?'),/Mumbai Tides/);
 assert.match(await ask(chase),/2 more runs/);
 await play(2);
 assert.match(await ask('Who is batting currently?'),/Nobody is batting/);
 assert.match(await ask(chase),/win by/);
 assert.match(await ask('Who is the Prime Minister of India?'),/cannot answer/);
});
test('mobile target answer follows the chase and clears on a new match',async()=>{
 const {readFile}=await import('node:fs/promises');
 const source=await readFile(new URL('../public-mobile/app.js',import.meta.url),'utf8');
 const state={cycle:18,innings:1,status:'live',maxOvers:20,scores:[{},{runs:96,legalBalls:71}],teams:[{},{name:'Mumbai Tides'}]};
 let answer;
 const ui=new Function('state','text',source.slice(source.indexOf('let activeQuestion'),source.indexOf("$('question').addEventListener"))+'return {ask,syncAnswer}') (state,(_,v)=>answer=v);
 await ui.ask('How many runs are required to win?');
 assert.match(answer,/first innings/);
 state.innings=2;state.target=165;ui.syncAnswer();
 assert.match(answer,/69 more runs from 49 legal balls/);
 state.scores[1].runs++;ui.syncAnswer();assert.match(answer,/68 more runs/);
 state.cycle++;ui.syncAnswer();assert.match(answer,/New match/);
});

test('distinct delivery model requests, rate-limit pause and uninterrupted live scoring',async t=>{
  const {createServer}=await import('node:http');
  let calls=0;
  const provider=createServer(async(req,res)=>{
    let data='';
    for await(const chunk of req)data+=chunk;
    const body=JSON.parse(data);
    calls++;
    if(req.headers.authorization!=='Bearer fake-local-key'||!body.messages?.length){
      res.writeHead(400).end(); return;
    }
    if(calls<3){
      const prompt=body.messages.at(-1).content;
      const {facts,allowed}=JSON.parse(prompt.slice(prompt.indexOf('{')));
      if(facts.seq!==calls)res.writeHead(400).end();
      else res.end(JSON.stringify({choices:[{message:{content:allowed.at(-1)}}]}));
    }
    else res.writeHead(429,{'retry-after':'60'}).end();
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  t.after(()=>provider.close());
  const dir=await mkdtemp(join(tmpdir(),'kb-ai-'));
  const app=await start(dir,false,{LLM_URL:'http://127.0.0.1:'+provider.address().port,LLM_API_KEY:'fake-local-key',LLM_MODEL:'mock'});
  t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true});});
  const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
  const {w,received}=await openWS(app.ws,0);
  t.after(()=>w.close());
  const commentary=()=>received.filter(m=>m.type==='commentary');
  for(const runs of [2,3,4,1]){
    const n=commentary().length;
    await request(app.base,'/api/matches/demo/simulate',{legal:true,runs},token);
    await waitFor(()=>commentary().length>n);
  }
  assert.deepEqual(commentary().map(m=>m.source),['llm','llm','local-bigram','local-bigram']);
  assert.equal(calls,3);
  const saved=(await request(app.base,'/api/matches/demo/balls?since=0')).json.balls;
  assert.deepEqual(saved.map(x=>x.source),commentary().map(x=>x.source));
  assert.deepEqual(saved.map(x=>x.commentary),commentary().map(x=>x.commentary));
  assert.deepEqual(received.filter(m=>m.type==='ball').map(m=>m.seq),[1,2,3,4]);
});

test('voice button sends recognized text and handles denied access',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../public-mobile/app.js',import.meta.url),'utf8');
  const code=source.split('\n').find(line=>line.startsWith('const Speech='));
  const controls={voice:{hidden:true},question:{}};
  let speech,asked,notice;
  class FakeSpeech{start(){speech=this;}}
  new Function('window','$','ask','notify',code)({webkitSpeechRecognition:FakeSpeech},id=>controls[id],q=>asked=q,msg=>notice=msg);
  assert.equal(controls.voice.hidden,false);
  controls.voice.onclick();
  speech.onresult({results:[[{transcript:'Who is batting currently?'}]]});
  assert.equal(asked,'Who is batting currently?');
  assert.equal(controls.question.value,asked);
  speech.onerror({error:'not-allowed'});
  assert.match(notice,/unavailable/);
});

test('run rate follows legal balls, innings and match completion without an AI request',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../public-mobile/app.js',import.meta.url),'utf8');
  const state={cycle:1,innings:1,status:'live',scores:[{runs:62,legalBalls:35},{runs:0,legalBalls:0}]};
  let answer;
  const ui=new Function('state','text',source.slice(source.indexOf('let activeQuestion'),source.indexOf("$('question').addEventListener"))+'return {ask,syncAnswer}') (state,(_,v)=>answer=v);
  await ui.ask('What is the current run rate?');
  assert.match(answer,/10\.63/);
  state.scores[0].runs++;ui.syncAnswer();assert.match(answer,/10\.80/);
  state.innings=2;ui.syncAnswer();assert.match(answer,/Innings 2 .*0\.00/);
  state.scores[1]={runs:64,legalBalls:48};state.status='complete';
  ui.syncAnswer();assert.match(answer,/Final run rate is 8\.00/);
  state.cycle++;ui.syncAnswer();assert.match(answer,/New match/);
});

test('local commentary uses only event facts for all legal and extra delivery types',async()=>{
  const {localLine}=await import('../commentary.mjs');
  for(const runs of [0,1,2,3,4,6]){
    for(const value of [0,0.31,0.7,0.999]){
      const line=localLine({legal:true,runs,batter:'K. Patel'},()=>value);
      assert.match(line,/K\. Patel/);
      assert.match(line,({0:/dot|no run/i,1:/single|one run/i,2:/2 runs/,3:/3 runs/,4:/four|boundary/i,6:/six|boundary/i})[runs]);
    }
  }
  for(const extra of ['wide','no-ball']){
    assert.match(localLine({legal:false,extra,runs:1}),new RegExp(extra,'i'));
  }
  assert.match(localLine({legal:true,wicket:true,batter:'S. Shah'}),/S\. Shah is (out|dismissed)/);
});

test('durability across application restarts including user, chat, delivery and prediction',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'krikbuzz-test-'));
 let app=await start(dir);
 t.after(async()=>{await stop(app.child); await rm(dir,{recursive:true,force:true});});
 const credentials={name:'Restart fan',email:'restart@test.example',password:'test-only-restart'};
 const fan=await request(app.base,'/api/auth/signup',credentials);
 const token=fan.json.token;
 const admin=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
 const hit=(path,b,auth)=>request(app.base,'/api/matches/demo/'+path,b,auth);
 const play=()=>hit('simulate',{runs:1,legal:true},admin);
 assert.equal((await hit('predictions',{innings:1,over:1,bucket:'6-10'},token)).status,201);
 assert.equal((await hit('chat',{text:'Great cricket'},token)).status,201);
 await play();
 await stop(app.child);app=await start(dir);
 assert.equal((await request(app.base,'/api/auth/login',credentials)).json.user.id,fan.json.user.id);
 assert.equal((await hit('chat')).json.messages[0].text,'Great cricket');
 assert.equal((await hit('balls?since=0')).json.balls[0].score.runs,1);
 for(let i=0;i<5;i++)assert.equal((await play()).status,200);
 assert.equal((await hit('leaderboard')).json.leaderboard[0].points,10);
 await stop(app.child);app=await start(dir);
 assert.equal((await hit('leaderboard')).json.leaderboard[0].points,10);
 assert.equal((await hit('chat',{text:'Still here'},token)).status,201);
});

test('fallback rejects unrelated statistics and blocks directed insults',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kb-fallback-'));
  const app=await start(dir);
  t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true})});
  const call=(path,body,token)=>request(app.base,'/api/matches/demo/'+path,body,token);
  const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
  await call('simulate',{runs:4,legal:true},token);
  for(const question of ['Who was the top scorer in the 2011 World Cup?','How many wickets will fall next over?','What was the run rate yesterday?','Who will win?','What is the required run rate?']){
    assert.match((await call('ask',{question})).json.answer,/cannot answer/);
  }
  for(const [question,pattern] of [['Who is the top scorer?',/A. Rao.*4 runs/],['Current score?',/4\/0/],['Run rate?',/24\.00/],['How many wickets have fallen?',/0 wickets/],['Last ball?',/FOUR/]]){
    assert.match((await call('ask',{question})).json.answer,pattern);
  }
  for(const text of ['you worthless clown','you are a loser','i.d.i.o.t','You are tr@sh']){
    assert.equal((await call('chat',{text},token)).status,422);
  }
  assert.equal((await call('chat',{text:'Great catch!'},token)).status,201);
  assert.deepEqual((await request(app.base,'/api/matches/demo/chat')).json.messages.map(m=>m.text),['Great catch!']);
});

test('after budget exhaustion cached wording uses the new batter and survives restart',async t=>{
  const {createServer}=await import('node:http');
  let calls=0;
  const provider=createServer(async(req,res)=>{
    let data='';for await(const chunk of req)data+=chunk;
    const prompt=JSON.parse(data).messages.at(-1).content;
    calls++;
    const content=JSON.parse(prompt.slice(prompt.indexOf('{'))).allowed[0];
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  const dir=await mkdtemp(join(tmpdir(),'kb-style-'));
  const env={LLM_URL:'http://127.0.0.1:'+provider.address().port,LLM_API_KEY:'local-test',LLM_MODEL:'mock',COMMENTARY_DAILY_LIMIT:'1'};
  let app=await start(dir,false,env);
  t.after(async()=>{await stop(app.child);provider.close();await rm(dir,{recursive:true,force:true})});
  for(const [seq,source,player] of [[1,'llm','A. Rao'],[2,'llm-cache','K. Patel']]){
    if(seq===2){await stop(app.child);app=await start(dir,false,env)}
    const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
    const {w,received}=await openWS(app.ws,seq-1);
    try{
      await request(app.base,'/api/matches/demo/simulate',{legal:true,runs:1},token);
      await waitFor(()=>received.some(x=>x.type==='commentary'));
      const event=received.find(x=>x.type==='commentary');
      assert.equal(event.source,source);
      assert.equal(event.commentary,player+' takes 1 run.');
      assert.equal(received.filter(x=>x.type==='ball')[0].seq,seq);
    }finally{w.close()}
  }
  assert.equal(calls,1);
});

test('shared minute budget prioritizes fans, reuses styles and survives restart',async t=>{
  const {createServer}=await import('node:http');
  const calls=[];
  const provider=createServer(async(req,res)=>{
    let data='';for await(const chunk of req)data+=chunk;
    const prompt=JSON.parse(data).messages.at(-1).content;
    const kind=prompt.startsWith('Classify')?'chat':prompt.includes('allowed')?'commentary':'ask';
    calls.push(kind);
    const content=kind==='chat'?'ALLOW':kind==='ask'?'score':JSON.parse(prompt.slice(prompt.indexOf('{'))).allowed[0];
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  const dir=await mkdtemp(join(tmpdir(),'kb-minute-'));
  const env={LLM_URL:'http://127.0.0.1:'+provider.address().port,LLM_API_KEY:'test',LLM_MODEL:'mock',COMMENTARY_DAILY_LIMIT:'12'};
  let app=await start(dir,false,env);
  t.after(async()=>{await stop(app.child);provider.close();await rm(dir,{recursive:true,force:true})});
  const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
  const post=(path,body)=>request(app.base,'/api/matches/demo/'+path,body,token);
  const {w,received}=await openWS(app.ws,0);
  try{
    const lines=()=>received.filter(e=>e.type==='commentary');
    for(const runs of [1,1,2,3,4,6]){
      const count=lines().length;
      await post('simulate',{legal:true,runs},token);
      await waitFor(()=>lines().length>count);
    }
    assert.deepEqual(lines().map(x=>x.source),['llm','llm-cache','llm','llm','llm','local-bigram']);
    assert.match(lines()[1].commentary,/K. Patel/);
    assert.equal((await post('chat',{text:'Great shot!'})).status,201);
    for(let i=0;i<4;i++)assert.match((await post('ask',{question:'Score?'})).json.answer,/17\/0/);
    assert.deepEqual(calls,['commentary','commentary','commentary','commentary','chat','ask','ask','ask']);
  }finally{w.close()}
  await stop(app.child);
  app=await start(dir,false,env);
  assert.match((await post('ask',{question:'Score?'})).json.answer,/17\/0/);
  assert.equal(calls.length,8);
});

test('50 simultaneous recent replays after restart and older history transition to live',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kb-replay-'));
  let app=await start(dir);
  const clients=[];
  t.after(async()=>{for(const client of clients)client.w.close();await stop(app.child);await rm(dir,{recursive:true,force:true})});
  const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
  const play=()=>request(app.base,'/api/matches/demo/simulate',{legal:true,runs:1},token);
  for(let i=0;i<105;i++)assert.equal((await play()).status,200);
  await stop(app.child);app=await start(dir);
  const begin=performance.now();
  await Promise.all(Array.from({length:50},async()=>{
    const client=await openWS(app.ws,100);
    clients.push(client);
  }));
  const seq=c=>c.received.filter(e=>e.type==='ball').map(e=>e.seq);
  await waitFor(()=>clients.every(c=>seq(c).length>=5),5000);
  t.diagnostic('50 clients caught up five balls in '+Math.round(performance.now()-begin)+' ms locally');
  const older=await openWS(app.ws,0);
  clients.push(older);
  await play();
  await waitFor(()=>clients.every(c=>seq(c).at(-1)===106),5000);
  for(const c of clients)assert.deepEqual(seq(c),c===older?Array.from({length:106},(_,i)=>i+1):[101,102,103,104,105,106]);
});

test('mixed legacy and compact deliveries rebuild exact snapshots after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kb-packed-'));
  let app=await start(dir);
  t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true})});
  const token=(await request(app.base,'/api/auth/login',{email:'admin@test.example',password:'long-test-secret-password'})).json.token;
  const base='/api/matches/demo/';
  const all=[];
  async function play(body){
    const r=await request(app.base,base+'simulate',body,token);
    assert.equal(r.status,200);
    all.push(r.json.ball);
  }
  await play({runs:4,legal:true});
  await play({runs:1,legal:false,extra:'wide'});
  await stop(app.child);
  // Turn only the first test row into the exact format produced by the older build.
  if(process.env.TEST_DATABASE_URL){
    const {Client}=await import('pg');
    const c=new Client({connectionString:process.env.TEST_DATABASE_URL});
    await c.connect();
    try{
      const schema='test_'+createHash('sha256').update(dir).digest('hex').slice(0,20);
      const table=schema+'.balls';
      assert.ok(JSON.parse((await c.query('SELECT body FROM '+table+' WHERE seq=2')).rows[0].body).v1);
      await c.query('UPDATE '+table+' SET body=$1 WHERE seq=1',[JSON.stringify(all[0])]);
    }finally{await c.end()}
  }else{
    const {DatabaseSync}=await import('node:sqlite');
    const db=new DatabaseSync(join(dir,'match.sqlite'));
    try{
      assert.ok(JSON.parse(db.prepare('SELECT body FROM balls WHERE seq=2').get().body).v1);
      db.prepare('UPDATE balls SET body=? WHERE seq=1').run(JSON.stringify(all[0]));
    }finally{db.close()}
  }
  app=await start(dir);
  await play({runs:1,legal:false,extra:'no-ball'});
  for(let i=0;i<10;i++)await play({legal:true,runs:0,wicket:true});
  await play({legal:true,runs:6});
  await play({legal:true,runs:1});
  for(let i=0;i<121;i++)await play({legal:true,runs:i%5});
  await stop(app.child);app=await start(dir);
  for(const since of [0,1,9,13,14,15,99,132,136]){
    const r=await request(app.base,base+'balls?since='+since);
    assert.deepEqual(r.json.balls,all.slice(since));
  }
  const {w,received}=await openWS(app.ws,0);
  try{
    await waitFor(()=>received.length>=all.length,5000);
    assert.deepEqual(received,all);
  }finally{w.close()}
  const history=(await request(app.base,base+'history?cycle=1')).json.balls;
  assert.deepEqual(history,all.slice(0,15).reverse().map(({state,...b})=>b));
});

import * as wp from 'web-push';
import {randomBytes} from 'node:crypto';
import {makeAlerts} from '../wicket-push.mjs';
import {openStorage} from '../storage.mjs';
function pushTestData(){
  const pair=wp.generateVAPIDKeys();
  return {env:{VAPID_PUBLIC_KEY:pair.publicKey,VAPID_PRIVATE_KEY:pair.privateKey},
    sub:{endpoint:'https://fcm.googleapis.com/fcm/send/test-only',
    keys:{p256dh:wp.generateVAPIDKeys().publicKey,auth:randomBytes(16).toString('base64url')}}};
}
test('Web Push config, fan signup, provider restriction and opt-out',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kb-webpush-'));
  const {env,sub}=pushTestData();
  const app=await start(dir,false,env);
  t.after(async()=>{await stop(app.child);await rm(dir,{recursive:true,force:true});});
  const call=(...args)=>request(app.base,...args);
  assert.deepEqual((await call('/api/push/config')).json,{publicKey:env.VAPID_PUBLIC_KEY});
  const path='/api/push/subscribe';
  assert.equal((await call(path,sub)).status,401);
  const {token}=(await call('/api/auth/signup',{name:'Fan',email:'fan@example.net',password:'test-password'})).json;
  assert.equal((await call(path,{...sub,endpoint:'https://example.net/private'},token)).status,400);
  assert.equal((await call(path,sub,token)).status,200);
  assert.equal((await call('/api/push/unsubscribe',sub)).status,200);
});
test('Only wickets notify, with encrypted payload, durable devices and expired device cleanup',async t=>{
  const {env,sub}=pushTestData();
  const dir=await mkdtemp(join(tmpdir(),'kb-device-'));
  const previous=process.env.DATABASE_URL;
  const open=async()=>{
    process.env.DATABASE_URL='';
    const old=process.env.REQUIRE_POSTGRES;
    process.env.REQUIRE_POSTGRES='0';
    try{return await openStorage(dir);}
    finally{
      if(previous===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=previous;
      if(old===undefined)delete process.env.REQUIRE_POSTGRES;else process.env.REQUIRE_POSTGRES=old;
    }
  };
  let db=await open();
  t.after(async()=>{await db.close();await rm(dir,{recursive:true,force:true});});
  await db.exec("CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('test')");
  let sent=0;
  const send=async(s,payload,options)=>{
    const details=wp.generateRequestDetails(s,payload,options);
    assert.ok(details.body.length>0);
    assert.equal(JSON.parse(payload).seq,12);
    sent++;
    if(sent===2)throw Object.assign(Error(),{statusCode:410});
  };
  let a=await makeAlerts(db,env,send);
  await a.change(sub,{id:'test'});await a.change(sub,{id:'test'});
  await db.close();db=await open();a=await makeAlerts(db,env,send);
  await a.publish({wicket:false});assert.equal(sent,0);
  const b={wicket:true,seq:12,cycle:1,batter:'Fan',score:{runs:10,wickets:1,overs:'1.1'}};
  await a.publish(b);assert.equal(sent,1);
  await a.publish(b);await a.publish(b);assert.equal(sent,2);
});
test('Service worker shows one wicket and opens the app on click with no tabs',async()=>{
  const {readFile}=await import('node:fs/promises');
  const events={},shown=[],opened=[];
  const worker={addEventListener:(k,fn)=>events[k]=fn,
    registration:{showNotification:(...args)=>shown.push(args)},
    clients:{matchAll:async()=>[],openWindow:url=>opened.push(url)}};
  new Function('self',await readFile(new URL('../public-mobile/sw.js',import.meta.url),'utf8'))(worker);
  let work;
  const waitUntil=p=>work=p;
  events.push({waitUntil,data:{json:()=>({title:'Wicket',seq:42,body:'Test'})}});await work;
  assert.equal(shown.length,1);assert.equal(shown[0][1].tag,'wicket-42');
  events.notificationclick({waitUntil,notification:{close(){}}});await work;
  assert.deepEqual(opened,['/']);
});
test('Alert button asks permission on click and registers and removes the browser device',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../public-mobile/app.js',import.meta.url),'utf8');
  const ui=source.slice(source.indexOf('async function setupWicketAlerts'),source.indexOf('void setupWicketAlerts();'));
  const {env,sub}=pushTestData();
  const button={setAttribute(){}},calls=[];
  let removed=false;
  const manager={getSubscription:async()=>null,subscribe:async opts=>{
    assert.equal(opts.userVisibleOnly,true);
    assert.equal(Buffer.from(opts.applicationServerKey).toString('base64url'),env.VAPID_PUBLIC_KEY);
    return {toJSON:()=>sub,unsubscribe:async()=>removed=true};
  }};
  const setup=new Function('window','navigator','Notification','$','api','session','localStorage','notify',ui+'return setupWicketAlerts()');
  await setup({Notification:{},PushManager:{}},{serviceWorker:{ready:Promise.resolve({pushManager:manager})}},
    {requestPermission:async()=>'granted'},()=>button,async(path,opts)=>{
      calls.push(path);if(opts)assert.deepEqual(opts.body,sub);return {publicKey:env.VAPID_PUBLIC_KEY};
    },{token:'fake'},{getItem:()=>null},()=>{});
  await button.onclick();assert.equal(button.textContent,'Push alerts on');
  await button.onclick();assert.ok(removed);assert.equal(button.textContent,'Wicket alerts');
  assert.deepEqual(calls,['/api/push/config','/api/push/subscribe','/api/push/unsubscribe']);
});
