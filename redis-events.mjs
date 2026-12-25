import {createClient} from 'redis';

export const channel=process.env.REDIS_CHANNEL || 'krikbuzz:demo:v1';
export function connection(){
  if(!process.env.REDIS_URL) throw Error('Set REDIS_URL for the secondary hub');
  const client=createClient({url:process.env.REDIS_URL,disableOfflineQueue:true,
    commandsQueueMaxLength:256,socket:{connectTimeout:4000}});
  client.on('error',()=>console.warn('Redis connection unavailable'));
  return client;
}

export function publisher(sequence){
  const client=connection();
  // Never hold up local delivery on a slow or unavailable broker.
  function publish(event){
    if(client.isReady) void client.publish(channel,JSON.stringify(event))
      .catch(()=>console.warn('Redis event skipped'));
  }
  const pulse=()=>publish({type:'pulse',seq:sequence()});
  client.on('ready',()=>{console.log('Redis publisher connected successfully');pulse();});
  setInterval(pulse,2000).unref();
  void client.connect().catch(()=>console.warn('Redis publisher offline'));
  return publish;
}

