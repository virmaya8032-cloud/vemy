import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const target=path.join(root,'public','version.json');
const lock=path.join(root,'.tiotik-version.lock');
let acquired=false;
try {
 const fd=fs.openSync(lock,'wx');fs.closeSync(fd);acquired=true;
 const current=JSON.parse(fs.readFileSync(target,'utf8'));
 const major=current.major??1,minor=current.minor??1;
 if(!Number.isSafeInteger(current.build)||current.build<1||current.build>=Number.MAX_SAFE_INTEGER||!Number.isSafeInteger(major)||major<1||!Number.isSafeInteger(minor)||minor<0||minor>=Number.MAX_SAFE_INTEGER)throw new Error('version.json tidak sah; deploy dihentikan.');
 const next={...current,build:current.build+1,major,minor:minor+1,version:`${major}.${minor+1}`,builtAt:new Date().toISOString()};
 fs.writeFileSync(target+'.tmp',JSON.stringify(next,null,2)+'\n');fs.renameSync(target+'.tmp',target);
 console.log(`Tiotik: menyediakan ver ${next.version}`);
 // the offline page is plain HTML: keep the year of its copyright line current
 const offline=path.join(root,'public','offline.html');
 if(fs.existsSync(offline)){const y=new Date().getFullYear();const s=fs.readFileSync(offline,'utf8');const t=s.replace(/© \d{4} Veramuthutimrayan/,`© ${y} Veramuthutimrayan`);if(t!==s)fs.writeFileSync(offline,t);}
} finally {if(acquired)fs.unlinkSync(lock);}
