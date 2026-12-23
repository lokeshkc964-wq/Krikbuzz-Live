// A small conditional language model for continuity when the LLM is unavailable.
// Learn next-word frequencies per event, with placeholders for trusted facts.
// Recombination is restricted to the event's own vocabulary and paths.
const training={
  wicket:['WICKET! NAME is out.','WICKET! NAME is dismissed.','NAME is out.','NAME is dismissed.'],
  wide:['Wide — one extra run.','Wide — one run added.','Wide ball — one extra run.'],
  'no-ball':['No-ball — one extra run.','No-ball — one run added.','No-ball — one extra run.'],
  0:['Dot ball for NAME.','No run for NAME.','Dot ball for NAME this time.','No run for NAME on this delivery.'],
  1:['NAME takes a single.','NAME adds one run.','NAME takes one run.','NAME adds a single.'],
  multiple:['NAME takes COUNT runs.','NAME adds COUNT runs.','NAME collects COUNT runs on this delivery.','NAME takes COUNT runs.'],
  4:['FOUR! NAME finds the boundary.','NAME hits a four.','FOUR! NAME adds four runs.','NAME finds the boundary.'],
  6:['SIX! NAME clears the boundary.','NAME hits a six.','SIX! NAME adds six runs.','NAME clears the boundary.']
};
const models=new Map();
for(const [event,examples] of Object.entries(training)){
  const next=new Map();
  for(const example of examples){
    let previous='';
    for(const token of example.split(' ')){
      if(!next.has(previous))next.set(previous,[]);
      next.get(previous).push(token);
      previous=token;
    }
  }
  models.set(event,next);
}
export function localLine(ball,random=Math.random){
  const key=ball.wicket?'wicket':!ball.legal?ball.extra:[2,3].includes(ball.runs)?'multiple':String(ball.runs);
  const next=models.get(key);
  if(!next)throw Error('Unsupported event');
  let token='';
  const words=[];
  while(next.has(token)&&words.length<18){
    const choices=next.get(token);
    token=choices[Math.floor(random()*choices.length)];
    words.push(token);
  }
  return words.join(' ').replace('NAME',ball.batter).replace('COUNT',String(ball.runs));
}
