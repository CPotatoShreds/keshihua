import {existsSync,mkdirSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const atRoot=relative=>fileURLToPath(new URL(relative,import.meta.url));

export default ({mode})=>({
 server:{
  host:'0.0.0.0',
  allowedHosts:['terminal.local'],
  proxy:{'/api':process.env.GUANCHAO_DEV_API_URL??'http://127.0.0.1:5300'}
 },
 build:{outDir:'dist/client'},
 plugins:mode==='sites'?[{
  name:'guanchao-replay-assets',
  apply:'build',
  closeBundle(){
   const source=atRoot('./dist/site-replay-data');
   if(!existsSync(atRoot('./dist/site-replay-data/snapshot.json'))){
    throw Error('Run npm run build:site to prepare the replay archive.');
   }
   const destination=atRoot('./dist/client/replay');
   mkdirSync(destination,{recursive:true});
   for(const name of readdirSync(source)){
    if(!name.endsWith('.json'))continue;
    writeFileSync(path.join(destination,name+'.gz'),gzipSync(readFileSync(path.join(source,name))));
   }
  }
 }]:[]
});
