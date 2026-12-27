// Serialize mutations so late responses cannot overwrite a newer action.
export function createActionQueue() {
 let tail=Promise.resolve();const pending=new Map();
 return {run(key,operation){
  if(pending.has(key))return pending.get(key);
  const task=tail.then(operation);pending.set(key,task);
  tail=task.catch(()=>{});
  task.then(()=>pending.delete(key),()=>pending.delete(key));return task;
 }};
}
// One initial read per sheet, then use acknowledged POST/DELETE results.
// State is discarded after failure and re-read before another mutation.
export function createRepostState({read,write}) {
 let state=null,loading=null,pending=null;
 const load=()=>{
  if(state!==null)return Promise.resolve(state);
  if(loading)return loading;
  loading=Promise.resolve().then(read).then(result=>{
   if(typeof result?.reposted!=='boolean')throw new Error('Status Repost tidak sah. Cuba semula.');
   state=result.reposted;return state;
  }).finally(()=>{loading=null;});
  return loading;
 };
 return {load,toggle(){
  if(pending)return pending;
  pending=(async()=>{
   const before=await load();
   const result=await write(!before);
   if(result?.reposted!==!before)throw new Error('Repost belum disahkan. Cuba semula.');
   state=result.reposted;return state;
  })().catch(error=>{state=null;throw error;}).finally(()=>{pending=null;});
  return pending;
 }};
}
