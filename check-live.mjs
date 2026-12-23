// Bounded, read-only test for your own service. Node 24+.
import assert from 'node:assert/strict';
const root=new URL(process.argv[2]||'http://localhost:3000');
if(!['http:','https:'].includes(root.protocol))throw Error('Expected an HTTP(S) URL');
const wsURL=new URL('/ws?matchId=demo&report=1',root);
wsURL.protocol=root.protocol==='https:'?'wss:':'ws:';
const clients=[], totals=new Map();
let failure,baseline,finish,low=-Infinity,high=Infinity,done=false;
const now=()=>performance.timeOrigin+performance.now();
async function sample(){
  const before=now();
  const r=await fetch(new URL('/api/matches',root),{signal:AbortSignal.timeout(65000),cache:'no-store'});
  assert.equal(r.status,200);
  const match=(await r.json()).matches.find(m=>m.id==='demo');
  const after=now();
  assert.ok(Number.isSafeInteger(match.seq)&&Number.isFinite(match.serverTime));
  // Bound the machine clock difference without assuming symmetric network latency.
  low=Math.max(low,before-match.serverTime-2);
  high=Math.min(high,after-match.serverTime+2);
  assert.ok(low<=high,'Inconsistent server clock. Retry with a stable network.');
  return match.seq;
}
async function until(ok,label,limit=30000){
  const start=now();
  while(!ok()){
    if(failure)throw failure;
    if(now()-start>limit)throw Error('Timeout: '+label);
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  if(failure)throw failure;
}
function connect(since,measure=true){
  const link=new URL(wsURL);
  link.searchParams.set('since',since);
  const socket=new WebSocket(link),c={socket,last:since,ready:false,closed:false,live:0};
  clients.push(c);
  socket.onerror=()=>{if(!done&&!c.closed)failure??=Error('WebSocket failure');};
  socket.onclose=()=>{if(!done&&!c.closed)failure??=Error('Unexpected disconnect');};
  socket.onmessage=e=>{
    const received=now();
    try{
      const b=JSON.parse(e.data);
      if(b.type==='caught-up'){
        assert.equal(b.since,since);assert.equal(b.through,c.last);assert.ok(!c.ready);
        c.ready=true;c.through=b.through;return;
      }
      if(b.type!=='ball')return;
      assert.equal(b.seq,c.last+1,'Missing, duplicate or out-of-order ball');
      c.last=b.seq;
      if(!c.ready)return;
      c.live++;
      if(!measure||baseline===undefined||b.seq<=baseline||b.seq>finish)return;
      assert.ok(Number.isFinite(b.timestamp));
      const times=totals.get(b.seq)||[];
      times.push(received-b.timestamp);totals.set(b.seq,times);
    }catch(error){failure??=error;}
  };
  return c;
}
try{
  console.log('Checking',root.origin);
  await sample();await sample();const since=await sample();
  for(let i=0;i<50;i++)connect(since);
  await until(()=>clients.every(c=>c.ready),'50 connections');
  baseline=Math.max(...clients.map(c=>c.last));finish=baseline+6;
  console.log('50 clients connected. Measuring six consecutive deliveries.');
  await until(()=>clients.every(c=>c.last>=finish),'six live deliveries');
  const delays=[];
  for(let n=baseline+1;n<=finish;n++){
    const values=totals.get(n)||[];
    assert.equal(values.length,50);delays.push(...values);
  }
  const first=clients[0];first.closed=true;first.socket.close();
  await until(()=>first.socket.readyState===3&&clients[1].last>=first.last+2,'disconnected interval');
  const expected=clients[1].last;
  const replay=connect(first.last,false);
  await until(()=>replay.ready&&replay.live>=1,'replay and next live ball');
  assert.ok(replay.through>=expected);
  await sample();
  const worst=Math.max(...delays);
  const lower=Math.max(0,Math.floor(worst-high)),upper=Math.ceil(worst-low);
  assert.ok(upper>=lower,'Server timestamps inconsistent');
  console.log('300/300 live messages in order. Replayed',replay.through-first.last,'balls, then resumed live.');
  console.log('Worst estimated timestamp-to-receipt delay:',lower,'to',upper,'ms');
  if(upper<=1000)console.log('PASS for this sample');
  else {console.log(lower>1000?'FAIL: over 1 second':'INCONCLUSIVE: clock/network uncertainty crosses 1 second');process.exitCode=2;}
}catch(e){console.error('Check incomplete:',e.message);process.exitCode=1;}
finally{done=true;for(const c of clients)c.socket.close();}
