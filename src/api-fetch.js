export async function apiFetch(url,options){
 if(import.meta.env?.MODE==='sites'){
  const {replayFetch}=await import('./site-replay.js');
  return replayFetch(url,options);
 }
 return fetch(url,options);
}
