// Secondary instance. Only the primary owns the DB, timers and side effects.
import http from 'node:http';
import https from 'node:https';
import {WebSocketServer,WebSocket} from 'ws';
import {connection,channel} from './redis-events.mjs';

const origin=new URL(process.env.PRIMARY_URL);
if(!['http:','https:'].includes(origin.protocol)||origin.href!==origin.origin+'/')
  throw Error('PRIMARY_URL must be a plain HTTP(S) origin');
const transport=origin.protocol==='https:'?https:http;
const sub=connection();
const hub=new WebSocketServer({noServer:true,maxPayload:131072,perMessageDeflate:false});
let lastPulse=0;
const ready=()=>sub.isReady && Date.now()-lastPulse<8000;
function disconnect(){
  lastPulse=0;
  for(const ws of hub.clients)ws.terminate();
}
sub.on('reconnecting',disconnect);
sub.on('end',disconnect);
setInterval(()=>{if(!ready())disconnect();},1000).unref();

function deliver(ws,event){
  if(ws.readyState!==WebSocket.OPEN)return;
  if(event.type==='ball'){
    if(event.seq<=ws.cursor)return;
    if(event.seq!==ws.cursor+1)return ws.terminate();
    ws.cursor=event.seq;
  }
  if(ws.bufferedAmount>1048576)return ws.terminate();
  ws.send(JSON.stringify(event));
}
function receive(raw){
  let event;
  try{event=JSON.parse(raw);}catch{return disconnect();}
  if(!event || typeof event.type!=='string')return disconnect();
  if(event.type==='pulse'){
    lastPulse=Date.now();
    for(const ws of hub.clients)if(!ws.pending && event.seq>ws.cursor)ws.terminate();
    return;
  }
  for(const ws of hub.clients){
    if(!ws.pending)deliver(ws,event);
    else if(ws.pending.length>=256)ws.terminate();
    else ws.pending.push(event);
  }
}

// Subscribe before taking the snapshot. Drain overlapping live balls exactly once.
async function catchUp(ws,since,report){
  ws.cursor=since;
  ws.pending=[];
  const abort=new AbortController();
  ws.once('close',()=>abort.abort());
  ws.on('error',()=>ws.terminate());
  do{
    const response=await fetch(origin.origin+'/api/matches/demo/replay-page?since='+ws.cursor,
      {signal:AbortSignal.any([abort.signal,AbortSignal.timeout(15000)]),redirect:'error'});
    if(!response.ok)throw Error('Replay unavailable');
    const {through,balls}=await response.json();
    if(!balls.length && through>ws.cursor)throw Error('Missing history');
    for(const ball of balls){
      if(ws.readyState!==WebSocket.OPEN)return;
      if(ball.type!=='ball'||ball.seq!==ws.cursor+1)throw Error('Invalid history');
      await new Promise((resolve,reject)=>ws.send(JSON.stringify(ball),e=>e?reject(e):resolve()));
      ws.cursor=ball.seq;
    }
    if(ws.cursor>=through)break;
  }while(ws.readyState===WebSocket.OPEN);
  for(const event of ws.pending)deliver(ws,event);
  ws.pending=null;
  if(report)deliver(ws,{type:'caught-up',since,through:ws.cursor});
}

// Same-origin client and API. Forward to a fixed trusted host only.
const server=http.createServer((req,res)=>{
  if(req.url==='/api/health'){
    const ok=ready();
    res.writeHead(ok?200:503,{'content-type':'application/json','cache-control':'no-store'});
    return res.end(JSON.stringify({status:ok?'ok':'unavailable'}));
  }
  if(!req.url.startsWith('/')||!['GET','HEAD','POST'].includes(req.method)){
    res.writeHead(400);return res.end();
  }
  const headers={};
  for(const name of ['content-type','authorization','accept','if-none-match'])
    if(req.headers[name])headers[name]=req.headers[name];
  const upstream=transport.request(origin,{method:req.method,path:req.url,headers},reply=>{
    const forwarded={...reply.headers};
    for(const name of ['connection','keep-alive','transfer-encoding'])delete forwarded[name];
    res.writeHead(reply.statusCode,forwarded);
    reply.on('error',()=>res.destroy());
    reply.pipe(res);
  });
  upstream.setTimeout(30000,()=>upstream.destroy());
  upstream.on('error',()=>{
    if(res.headersSent)return res.destroy();
    res.writeHead(502);res.end();
  });
  res.on('close',()=>upstream.destroy());
  req.pipe(upstream);
});
server.on('upgrade',(req,socket,head)=>{
  try{
    const url=new URL(req.url,'http://localhost');
    const since=Number(url.searchParams.get('since')||0);
    if(url.pathname!=='/ws'||url.searchParams.get('matchId')!=='demo'||
       !Number.isSafeInteger(since)||since<0)return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    if(!ready())return socket.end('HTTP/1.1 503 Unavailable\r\n\r\n');
    hub.handleUpgrade(req,socket,head,ws=>{
      void catchUp(ws,since,url.searchParams.get('report')==='1').catch(()=>ws.terminate());
    });
  }catch{socket.destroy();}
});
await sub.connect();
await sub.subscribe(channel,receive);
server.listen(Number(process.env.PORT||3001),'0.0.0.0',()=>{
  console.log('Redis hub listening on '+server.address().port);
});
