import * as push from 'web-push';
import {createECDH} from 'node:crypto';

const providers = new Set(['fcm.googleapis.com','updates.push.services.mozilla.com',
  'web.push.apple.com','wns2-bl2p.notify.windows.com']);
function validSubscription(s) {
  try {
    if(typeof s.endpoint!=='string'||s.endpoint.length>2048)return false;
    const url=new URL(s.endpoint);
    if(url.protocol!=='https:'||url.href!==s.endpoint||url.port||url.username||url.password||
       url.hash||url.pathname==='/'||!providers.has(url.hostname))return false;
    return typeof s.keys?.auth==='string' && /^[\w-]{22}$/.test(s.keys.auth) &&
      typeof s.keys.p256dh==='string' && /^[\w-]{87}$/.test(s.keys.p256dh) &&
      Buffer.from(s.keys.p256dh,'base64url')[0]===4;
  } catch {return false;}
}

export async function makeAlerts(db,env=process.env,deliver=push.sendNotification){
  const publicKey=env.VAPID_PUBLIC_KEY, privateKey=env.VAPID_PRIVATE_KEY;
  if(!publicKey&&!privateKey)return null;
  const pair=createECDH('prime256v1');
  pair.setPrivateKey(Buffer.from(privateKey,'base64url'));
  if(pair.getPublicKey().toString('base64url')!==publicKey)throw Error('VAPID key mismatch');
  const subject=env.VAPID_SUBJECT||'https://github.com/lokeshkc964-wq/Krikbuzz-Live';
  push.setVapidDetails(subject,publicKey,privateKey);
  await db.exec('CREATE TABLE IF NOT EXISTS wicket_devices(endpoint TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),auth_key TEXT NOT NULL,device_key TEXT NOT NULL)');
  const remove=s=>db.prepare('DELETE FROM wicket_devices WHERE endpoint=? AND auth_key=?').run(s.endpoint,s.keys.auth);
  async function change(s,user,off=false){
    if(!validSubscription(s))return 400;
    if(off){await remove(s);return 200;}
    if(!user)return 401;
    return db.serial(async()=>{
      const count=await db.prepare('SELECT COUNT(*) AS n FROM wicket_devices WHERE user_id=? AND endpoint<>?').get(user.id,s.endpoint);
      if(Number(count.n)>=5)return 429;
      const result=await db.prepare(`INSERT INTO wicket_devices(endpoint,user_id,auth_key,device_key)
        VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id
        WHERE wicket_devices.auth_key=excluded.auth_key AND wicket_devices.device_key=excluded.device_key`)
        .run(s.endpoint,user.id,s.keys.auth,s.keys.p256dh);
      return result.changes?200:409;
    });
  }
  async function publish(b){
    if(!b.wicket)return;
    const payload=JSON.stringify({seq:b.seq,title:'Wicket! · Match '+b.cycle,
      body:b.batter+' is out. '+b.score.runs+'/'+b.score.wickets+' after '+b.score.overs+' overs.'});
    const rows=await db.prepare('SELECT * FROM wicket_devices').all();
    let cursor=0;
    async function worker(){
      while(cursor<rows.length){
        const row=rows[cursor++];
        const s={endpoint:row.endpoint,keys:{auth:row.auth_key,p256dh:row.device_key}};
        if(!validSubscription(s))continue;
        try{await deliver(s,payload,{TTL:60,timeout:5000,urgency:'high'});}
        catch(e){
          if([404,410].includes(e.statusCode))await remove(s);
          else console.warn('Wicket push failed',Number(e.statusCode)||'transport');
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(5,rows.length)},worker));
  }
  return {publicKey,change,publish};
}
