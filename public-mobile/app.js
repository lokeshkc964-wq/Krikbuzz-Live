'use strict';
const $=id=>document.getElementById(id);
let session;try{session=JSON.parse(localStorage.getItem('kb-session')||'null');}catch{}
let state=null,lastSeq=0,socket=null,retry=500,feed=[],messages=[],authMode='login',userInnings=false,toastTimer;
const text=(id,value)=>{$(id).textContent=value;};
function el(tag,cls,value){const e=document.createElement(tag);if(cls)e.className=cls;if(value!==undefined)e.textContent=value;return e;}
function notify(s){const t=$('toast');t.textContent=s;t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.hidden=true,3000);}
function status(s,online=false){text('connection',s);$('connection').className='connection '+(online?'online':'offline');}
async function api(path,options={}){const headers={};if(options.body!==undefined)headers['Content-Type']='application/json';if(session?.token)headers.Authorization='Bearer '+session.token;const r=await fetch(path,{signal:options.signal,method:options.method||'GET',headers,body:options.body===undefined?undefined:JSON.stringify(options.body)});const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed');return j;}
function scoreString(s){return s.runs+'/'+s.wickets;}
function overs(s){return Math.floor(s.legalBalls/6)+'.'+s.legalBalls%6;}
function ballLabel(b){return b.wicket?'W':!b.legal?(b.extra==='wide'?'Wd':'Nb'):String(b.runs);}
function chip(b){return el('span','ball-chip'+(b.wicket?' wicket':b.legal&&[4,6].includes(b.runs)?' boundary':''),ballLabel(b));}
function predictionTarget(){if(!state||state.status!=='live')return null;const s=state.scores[state.innings-1],cur=Math.floor(s.legalBalls/6)+1;const started=feed.some(b=>b.cycle===state.cycle&&b.innings===state.innings&&b.over===cur)||s.legalBalls%6!==0;const over=cur+(started?1:0);return over<=state.maxOvers?{innings:state.innings,over}:null;}
function renderState(){if(!state)return;syncAnswer();renderInsights();const [a,b]=state.scores,s=state.scores[state.innings-1];text('score-bgl',scoreString(a));text('score-mum',state.innings===1&&!b.deliveryCount?'—':scoreString(b));text('overs-bgl',overs(a)+' overs');text('overs-mum',state.innings===1&&!b.deliveryCount?'Yet to bat':overs(b)+' overs');text('innings-label','Innings '+state.innings+' of 2');text('match-cycle','Match '+state.cycle);text('match-status',state.status==='complete'?'FINAL':'LIVE');text('match-note',state.result||(state.innings===2?state.teams[1].name+' need '+Math.max(0,state.target-b.runs)+' from '+Math.max(0,state.maxOvers*6-b.legalBalls)+' legal balls':state.teams[0].name+' batting first'));text('rate',s.legalBalls?(s.runs*6/s.legalBalls).toFixed(2):'0.00');text('current-over',overs(s));text('seq','Seq '+lastSeq);$('recent').replaceChildren(...feed.filter(b=>b.cycle===state.cycle&&b.innings===state.innings).slice(0,6).reverse().map(chip));const target=predictionTarget();
const newTarget=[state.cycle,target?.innings,target?.over].join('/');
if(newTarget!==previousTarget)text('predict-status','');
previousTarget=newTarget;
text('predict-label',target?'Innings '+target.innings+' · Over '+target.over:'Predictions closed');document.querySelectorAll('[data-bucket]').forEach(b=>b.disabled=!target);if(!userInnings)$('innings-select').value=String(state.innings);renderScorecard();try{localStorage.setItem('kb-cache',JSON.stringify({state,feed:feed.slice(0,100),lastSeq}));}catch{}}
function renderScorecard(){if(!state)return;const i=Number($('innings-select').value)-1;const s=state.scores[i];text('batting-team',state.teams[i].name);$('batters').replaceChildren(...s.batters.map((b,j)=>{const row=el('tr');const active=!s.finished&&(s.striker===j||s.nonStriker===j)&&state.innings===i+1;[state.players[i][j]+(active?' *':b.out?' (out)':''),b.runs,b.balls,b.fours,b.sixes,b.balls?(b.runs*100/b.balls).toFixed(1):'—'].forEach(x=>row.append(el('td','',x)));return row;}));}
// Keep unchanged rows in the accessibility tree during live updates.
function renderFeed(){
  const log=$('feed');
  const balls=feed.filter(x=>x.cycle===state.cycle).slice(0,40);
  if(!balls.length)return;
  const bySeq=new Map(balls.map(x=>[String(x.seq),x]));
  const kept=new Map();
  for(const row of Array.from(log.children)){
    const ball=bySeq.get(row.dataset.seq);
    if(!ball){row.remove();continue;}
    kept.set(ball.seq,row);
    const line=row.querySelector('p');
    if(ball.commentary && line.textContent!==ball.commentary)line.textContent=ball.commentary;
  }
  let next=null;
  for(const ball of balls.reverse()){
    let row=kept.get(ball.seq);
    if(!row){
      row=deliveryRow(ball);
      row.dataset.seq=String(ball.seq);
      log.insertBefore(row,next);
    }
    next=row;
  }
}
function deliveryRow(b){const row=el('article','feed-row');const col=el('div');col.append(el('small','',`Seq ${b.seq} · Match ${b.cycle} · Innings ${b.innings} · Over ${b.over}, ball ${b.ball} · ${b.score.runs}/${b.score.wickets}`),el('p','',b.commentary||(b.wicket?'Wicket!':!b.legal?'Extra delivery':b.runs?b.batter+' adds '+b.runs+' run'+(b.runs!==1?'s':''):'Dot ball')+' — commentary updating…'));row.append(chip(b),col);return row;}
function renderLeaderboard(xs){$('leaderboard').replaceChildren(...(xs.length?xs.map(x=>{const li=el('li');const name=el('div');name.append(el('span','rank','#'+x.rank),el('span','',x.name));li.append(name,el('span','points',x.points+' pts'));return li;}):[el('li','empty','No predictions scored yet.')]));}
function renderChat(){if(!messages.length)return;$('chat').replaceChildren(...messages.slice(-50).map(m=>{const item=el('div','chat-message');item.append(el('strong','',m.name),el('time','',new Date(m.created).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})),el('p','',m.text));return item;}));$('chat').scrollTop=$('chat').scrollHeight;}
function addSummary(x){const box=$('summaries');if(box.classList.contains('empty')){box.className='';box.replaceChildren();}const h=el('h3','', 'Innings '+x.innings);const list=el('ul','highlights');x.highlights.forEach(v=>list.append(el('li','',v)));box.append(h,list);}
function processBall(b){if(b.seq<=lastSeq){const old=feed.find(x=>x.seq===b.seq);if(old&&b.commentary)old.commentary=b.commentary;return;}if(lastSeq&&b.seq!==lastSeq+1){socket?.close();return;}if(state&&b.cycle!==state.cycle){
  feed=[];userInnings=false;renderLeaderboard([]);$('graph-innings').value='auto';
  text('answer','Ask about this match.');
$('summaries').className='empty';text('summaries','Highlights appear when an innings ends.');}lastSeq=b.seq;state=b.state;feed.unshift(b);feed=feed.slice(0,150);renderState();renderFeed();if(b.wicket&&document.hidden&&localStorage.getItem('kb-alerts')==='yes'&&'Notification'in window&&Notification.permission==='granted')navigator.serviceWorker?.ready.then(r=>r.showNotification('Wicket!',{body:b.batter+' is out',icon:'/icon.svg'})).catch(()=>{});}
function connect(){const proto=location.protocol==='https:'?'wss:':'ws:';socket=new WebSocket(proto+'//'+location.host+'/ws?matchId=demo&since='+lastSeq+'&report=1');socket.onopen=()=>{retry=500;status('Syncing…');};socket.onmessage=e=>{try{const m=JSON.parse(e.data);if(m.type==='caught-up'){
  if(m.since>0 && m.through>m.since && lastSeq===m.through)showRecovery(m.since,m.through);
  status('Live',true);
  if(m.through>m.since) refreshPanels();
}else if(m.type==='ball')processBall(m);else if(m.type==='commentary'){const b=feed.find(b=>b.seq===m.seq);if(b){b.commentary=m.commentary;renderFeed();}}else if(m.type==='leaderboard')renderLeaderboard(m.leaderboard);else if(m.type==='chat'){if(!messages.some(x=>x.id===m.message.id))messages.push(m.message);renderChat();}else if(m.type==='summary'&&m.cycle===state?.cycle)addSummary(m);}catch(e){console.error(e);}};socket.onclose=()=>{status('Reconnecting…');setTimeout(connect,retry);retry=Math.min(retry*2,8000);};socket.onerror=()=>socket.close();}
function mergeMessages(rows){
  const byId=new Map([...rows,...messages].map(m=>[m.id,m]));
  messages=[...byId.values()].sort((a,b)=>a.id-b.id).slice(-50);
  renderChat();
}
async function initialize(){
  try{
    const cache=JSON.parse(localStorage.getItem('kb-cache')||'null');
    if(cache){state=cache.state;feed=cache.feed;lastSeq=cache.lastSeq;renderState();renderFeed();}
  }catch{}
  try{
    const {matches}=await api('/api/matches',{signal:AbortSignal.timeout(8000)});
    const fresh=matches[0];
    if(fresh.seq<lastSeq||fresh.cycle!==state?.cycle)feed=[];
    state=fresh;lastSeq=fresh.seq;renderState();
  }catch{status('Offline · cached');}
  connect();
  const cycle=state?.cycle;
  void refreshPanels();
  try{
    const r=await api('/api/matches/demo/balls?since='+Math.max(0,lastSeq-100));
    if(state?.cycle!==cycle)return;
    const history=r.balls.filter(b=>b.seq<=lastSeq&&b.cycle===cycle);
    const merged=new Map([...feed,...history].map(b=>[b.seq,b]));
    feed=[...merged.values()].sort((a,b)=>b.seq-a.seq).slice(0,150);
    renderFeed();
  }catch{notify('Delivery history unavailable');}
}
function updateAccount(){text('account',session?.user?.name?'Sign out':'Sign in');}
function openAuth(){if(session)return;$('auth-dialog').showModal();}
$('account').onclick=()=>{if(session){session=null;localStorage.removeItem('kb-session');updateAccount();notify('Signed out');}else openAuth();};
$('close-auth').onclick=()=>$('auth-dialog').close();
$('auth-toggle').onclick=()=>{authMode=authMode==='login'?'signup':'login';text('auth-heading',authMode==='login'?'Sign in':'Create fan account');text('auth-submit',authMode==='login'?'Sign in':'Create account');text('auth-toggle',authMode==='login'?'New fan? Create account':'Already registered? Sign in');$('name-label').hidden=authMode==='login';$('name').required=authMode==='signup';$('password').autocomplete=authMode==='login'?'current-password':'new-password';text('auth-error','');};
$('auth-form').onsubmit=async e=>{e.preventDefault();$('auth-submit').disabled=true;try{session=await api('/api/auth/'+authMode,{method:'POST',body:{email:$('email').value,password:$('password').value,name:$('name').value}});localStorage.setItem('kb-session',JSON.stringify(session));$('auth-dialog').close();$('password').value='';updateAccount();notify('Welcome, '+session.user.name);}catch(e){text('auth-error',e.message);}finally{$('auth-submit').disabled=false;}};
document.querySelectorAll('[data-bucket]').forEach(b=>b.onclick=async()=>{if(!session){openAuth();return;}const target=predictionTarget();if(!target)return;b.disabled=true;try{await api('/api/matches/demo/predictions',{method:'POST',body:{...target,bucket:b.dataset.bucket}});text('predict-status','Prediction saved for over '+target.over+'.');notify('Prediction saved');}catch(e){text('predict-status',e.message);}finally{b.disabled=false;}});
$('chat-form').onsubmit=async e=>{
  e.preventDefault();
  if(!session){openAuth();return;}
  const input=$('message'),button=e.currentTarget.querySelector('button');
  if(button.disabled)return;
  const draft=input.value;
  button.disabled=true;
  text('chat-status','Sending…');
  try{
    const r=await api('/api/matches/demo/chat',{method:'POST',body:{text:draft},signal:AbortSignal.timeout(20000)});
    mergeMessages([r.message]);
    if(input.value===draft)input.value='';
    text('chat-status','Sent');
  }catch(error){
    text('chat-status',error.name==='TimeoutError'?'Send unconfirmed. Check chat before retrying.':error.message);
  }finally{button.disabled=false;}
};
let activeQuestion=null;
function syncAnswer(){
  const current=activeQuestion;
  if(!current||!state)return;
  if(current.cycle!==state.cycle){
    activeQuestion=null;
    text('answer','New match. Ask a question to see the latest stats.');
  }else if(current.rate){
    const score=state.scores[state.innings-1];
    const rate=score.legalBalls?(score.runs*6/score.legalBalls).toFixed(2):'0.00';
    const label=state.status==='complete'?'Final':'Current';
    text('answer','Innings '+state.innings+' · '+label+' run rate is '+rate+' runs per over.');
  }else if(current.chase){
    const s=state.scores[1];
    text('answer',state.status==='complete'?state.result:state.innings===1?
      'The target will be known after the first innings.':
      'The target is '+state.target+' runs. '+state.teams[1].name+' need '+Math.max(0,state.target-s.runs)+' more runs from '+(6*state.maxOvers-s.legalBalls)+' legal balls.');
  }else if(current.innings!==state.innings||current.status!==state.status){
    activeQuestion=null;
    text('answer','Match updated. Ask again for the latest figures.');
  }
}
async function ask(q){
  const request=activeQuestion={cycle:state?.cycle,innings:state?.innings,status:state?.status,
    rate:!!state&&/^(?:(?:what(?: is|’s|'s)|tell me|show me) )?(?:the )?(?:current |live )?run[ -]?rate(?: now| right now)?[?.!]*$/i.test(q.trim().replace(/\s+/g,' ')),
    chase:!!state&&/^(?:(?:what(?: is|’s|'s) (?:the )?)?target|(?:how many )?(?:more )?runs (?:are |do (?:we|they) )?(?:required|needed|need)(?: to win)?|how many runs to win)[?.!]*$/i.test(q.trim().replace(/\s+/g,' '))};
  if(request.rate||request.chase){syncAnswer();return;}
  text('answer','Checking match data…');
  try{
    const r=await api('/api/matches/demo/ask',{method:'POST',body:{question:q}});
    if(activeQuestion===request)text('answer',r.answer);
  }catch(e){if(activeQuestion===request)text('answer',e.message);}
}
$('question').addEventListener('input',()=>{
  if(activeQuestion){activeQuestion=null;text('answer','Press Ask to submit your question.');}
});
$('ask-form').onsubmit=e=>{e.preventDefault();ask($('question').value);};document.querySelectorAll('[data-question]').forEach(b=>b.onclick=()=>{$('question').value=b.dataset.question;ask(b.dataset.question);});
const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;if(Speech){$('voice').hidden=false;$('voice').onclick=()=>{const rec=new Speech();rec.lang='en-IN';rec.onresult=e=>{$('question').value=e.results[0][0].transcript;ask($('question').value);};rec.onerror=()=>notify('Voice input unavailable');try{rec.start();}catch{notify('Voice input unavailable');}};}
$('innings-select').onchange=()=>{userInnings=true;renderScorecard();};
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>{
  document.querySelectorAll('.tab').forEach(x=>{
    x.classList.toggle('active',x===t);
    if(x===t)x.setAttribute('aria-current','location');
    else x.removeAttribute('aria-current');
  });
  const section=$(t.dataset.target);
  section.tabIndex=-1;
  if(!section.hasAttribute('aria-label'))section.setAttribute('aria-label',t.textContent);
  section.focus({preventScroll:true});
  section.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
});
$('theme').onclick=()=>{document.body.classList.toggle('light');localStorage.setItem('kb-theme',document.body.classList.contains('light')?'light':'dark');};
if(localStorage.getItem('kb-theme')==='light')document.body.classList.add('light');
if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
async function setupWicketAlerts(){
  if(!('Notification' in window && 'serviceWorker' in navigator))return;
  const button=$('wicket-alerts');
  const local=()=>localStorage.getItem('kb-alerts')==='yes';
  let sub=null,reg,key;
  function refresh(){
    const enabled=!!sub||local();
    button.setAttribute('aria-pressed',String(enabled));
    button.textContent=sub?'Push alerts on':local()?'Tab alerts on':'Wicket alerts';
    button.hidden=false;
  }
  try{
    if('PushManager' in window){
      key=(await api('/api/push/config')).publicKey;
      reg=await navigator.serviceWorker.ready;
      sub=await reg.pushManager.getSubscription();
      if(sub)localStorage.removeItem('kb-alerts');
    }
  }catch{notify('Could not check push settings. Reload to retry.');return;}
  refresh();
  button.onclick=async()=>{
    button.disabled=true;
    try{
      if(sub){
        await api('/api/push/unsubscribe',{method:'POST',body:sub.toJSON()});
        await sub.unsubscribe();
        sub=null;
        notify('Wicket alerts off');
      }else if(local()){
        localStorage.removeItem('kb-alerts');
        notify('Tab alerts off');
      }else{
        if(key&&!session){openAuth();return;}
        if(await Notification.requestPermission()!=='granted'){notify('Allow notifications in browser settings');return;}
        if(key){
          const bytes=Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
          const pending=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
          try{await api('/api/push/subscribe',{method:'POST',body:pending.toJSON()});}
          catch(e){await pending.unsubscribe();throw e;}
          sub=pending;
          notify('Wicket push enabled on this device');
        }else{
          localStorage.setItem('kb-alerts','yes');
          notify('Alerts enabled only while this tab stays connected');
        }
      }
    }catch(e){notify(e.message||'Unable to change wicket alerts');}
    finally{refresh();button.disabled=false;}
  };
}
void setupWicketAlerts();


let previousTarget='', query, before, requestId=0, recoveryRange;
function showRecovery(since, through){
  recoveryRange={since,through};
  const count=through-since;
  text('recovery','Review '+count+' recovered '+(count===1?'delivery':'deliveries'));
  $('recovery').hidden=false;
  notify('Caught up through sequence '+through);
}
function openHistory(range,selection){
  $('search-history').reset();
  $('match-filter').value=range?'':state?.cycle||'';
  $('after-filter').value=range?range.since:'';
  if(selection){
    $('innings-filter').value=String(selection.innings);
    $('over-filter').value=selection.over;
  }
  $('archive').showModal();
  loadHistory(false,range?.through);
}
async function loadHistory(append=false,through){
  const id=++requestId;
  if(!append){
    before=null;
    query=new URLSearchParams();
    for(const [param,field] of [['cycle','match'],['innings','innings'],['over','over'],['from','after']]){
      const value=$(field+'-filter').value;
      if(value!=='')query.set(param,param==='from'?Number(value)+1:value);
    }
    if(through)query.set('to',through);
    $('history-list').replaceChildren();
  }
  const params=new URLSearchParams(query);
  if(before)params.set('before',before);
  $('more-history').hidden=true;
  text('history-info','Loading deliveries…');
  try{
    const page=await api('/api/matches/demo/history?'+params);
    if(id!==requestId)return;
    $('history-list').append(...page.balls.map(deliveryRow));
    before=page.balls.at(-1)?.seq;
    const n=$('history-list').childElementCount;
    text('history-info',n?n+' shown · newest first'+(query.has('to')?' · through Seq '+query.get('to'):''):'No deliveries match these filters.');
    $('more-history').hidden=!page.more;
  }catch(error){
    if(id!==requestId)return;
    text('history-info',navigator.onLine?error.message:'Reconnect to browse the full match history.');
    $('more-history').hidden=!append;
  }
}
$('history-open').onclick=()=>openHistory();
$('recovery').onclick=()=>openHistory(recoveryRange);
$('close-history').onclick=()=>$('archive').close();
$('search-history').onsubmit=e=>{e.preventDefault();loadHistory()};
$('more-history').onclick=()=>loadHistory(true);

async function refreshPanels(){
  const cycle=state?.cycle;
  const [board,chat,summary]=await Promise.allSettled(['leaderboard','chat','summaries'].map(k=>api('/api/matches/demo/'+k)));
  if(state?.cycle!==cycle)return;
  if(board.value)renderLeaderboard(board.value.leaderboard);
  if(chat.value)mergeMessages(chat.value.messages);
  if(summary.value?.summaries.length){
    $('summaries').replaceChildren();
    summary.value.summaries.forEach(addSummary);
  }
}
function renderInsights(){
  if(!state)return;
  const i=state.innings-1,s=state.scores[i],a=s.analysis;
  const remaining=state.maxOvers*6-s.legalBalls,need=state.target-s.runs;
  text('pace-label',i?'Required rate':'Extras');
  text('pace',i?(remaining>0&&need>0&&!s.finished&&state.status==='live'?(6*need/remaining).toFixed(2):'—'):(a?.extras??'—'));
  $('chase').hidden=!i;
  if(i){$('chase').max=state.target;$('chase').value=s.runs;}
  const n=Number($('graph-innings').value)||state.innings;
  const bins=state.scores[n-1].analysis?.overs||[];
  const highest=Math.max(0,...bins.map(x=>x.runs));
  text('graph-context',state.teams[n-1].short+' · '+(bins.length?'Select an over for details':'Waiting for deliveries'));
  const best=bins.findIndex(x=>x.runs===highest);
  text('best-over',best<0?'':'Most runs · Over '+(best+1)+' · '+highest);
  const graph=$('bars');
  for(let j=0;j<state.maxOvers;j++){
    const over=j+1,bin=bins[j],button=graph.children[j]||el('button','over-column');
    if(!button.parentNode)graph.append(button);
    button.disabled=!bin;
    const bar=el('span','pillar');
    bar.style.height=bin?Math.max(3,84*bin.runs/Math.max(10,highest))+'px':'2px';
    const label='Over '+over+(bin?', '+bin.runs+' runs, '+bin.wickets+' wickets':' pending');
    button.title=label;button.setAttribute('aria-label',label);
    button.replaceChildren(el('span','fall',bin?.wickets?'●':''),el('b','',bin?.runs??''),bar,el('span','over-number',over));
    button.onclick=()=>openHistory(null,{over,innings:n});
  }
  const done=s.finished||state.status==='complete';
  text('crease-title',done?'Innings complete':'At the crease');
  text('batting-id',state.teams[i].short);
  text('pair',done?'Final score · '+scoreString(s):a?'Partnership · '+a.standRuns+' runs off '+a.standBalls+' balls':'Waiting for updates');
  const ranked=s.batters.map((b,k)=>k).filter(k=>s.batters[k].balls>0).sort((x,y)=>s.batters[y].runs-s.batters[x].runs);
  const names=state.players[i];
  const active=done?ranked.slice(0,2):[s.striker,s.nonStriker];
  $('pair-list').replaceChildren(...active.map(k=>{
    const b=s.batters[k],row=el('div','batter-line');
    row.append(el('span','',names[k]+(!done&&k===s.striker?' *':'')),el('strong','',b.runs+' ('+b.balls+')'));
    return row;
  }));
  text('leading',done?'Extras · '+(a?.extras??'—'):ranked.length?'Top scorer · '+names[ranked[0]]+' · '+s.batters[ranked[0]].runs:'* On strike');
}
$('graph-innings').onchange=renderInsights;
updateAccount();initialize();
