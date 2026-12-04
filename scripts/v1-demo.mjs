import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

const args=process.argv.slice(2);
const sourceArgs=[],options={};
for(let i=0;i<args.length;i+=2){
 const key=args[i],value=args[i+1];
 if(!value||!['--port','--state-dir','--start-at','--ratio','--speed','--dir'].includes(key)){
  throw new Error('Usage: npm run demo:v1 -- [--start-at <UTC time>] [--speed <rate>] [--port <port>] [--state-dir <directory>] [--dir <archive>]');
 }
 if(key==='--port'||key==='--state-dir')options[key]=value;
 else sourceArgs.push(key,value);
}
const root=path.resolve('server/.data/demo-runs');
if(!options['--state-dir'])fs.mkdirSync(root,{recursive:true});
const stateDir=options['--state-dir']?path.resolve(options['--state-dir']):fs.mkdtempSync(path.join(root,'run-'));
const children=new Set();
let stopping=false;
function stop(code=0){
 if(stopping)return;
 stopping=true;
 process.exitCode=code;
 for(const child of children)child.kill();
}
process.once('SIGINT',()=>stop());
process.once('SIGTERM',()=>stop());

function launch(argv,env,stdout){
 const child=spawn(process.execPath,argv,{env:{...process.env,...env},stdio:['ignore',stdout?'pipe':'inherit','inherit']});
 children.add(child);
 if(stdout)child.stdout.setEncoding('utf8').on('data',stdout);
 child.once('error',error=>{console.error(error.message);stop(1);});
 child.once('exit',code=>{children.delete(child);stop(code??1);});
 return child;
}

let pending='';
console.log('[v1-demo] observer state: '+stateDir);
launch(['corpus/v1/start.js','--port','0','--token','demo',...sourceArgs],{},chunk=>{
 process.stdout.write(chunk);
 if(pending===null||stopping)return;
 pending+=chunk;
 const address=pending.match(/listening (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
 if(!address)return;
 pending=null;
 launch(['server/v1/main.js'],{
  GUANCHAO_SOURCE_KIND:'demo',GUANCHAO_SOURCE_URL:address,GUANCHAO_SOURCE_TOKEN:'demo',
  GUANCHAO_STATE_DIR:stateDir,GUANCHAO_HOST:'127.0.0.1',GUANCHAO_PORT:options['--port']??'0'
 });
});
