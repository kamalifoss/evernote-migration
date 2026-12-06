import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
export const GiB=1024**3;
export function sha256(value){return createHash('sha256').update(value).digest('hex');}
export function bytes(value){if(Buffer.isBuffer(value))return value;if(typeof value==='string')return Buffer.from(value,'binary');if(value?.type==='Buffer')return Buffer.from(value.data);return Buffer.from(value||[]);}
export function safeName(value,max=90){let s=String(value||'未命名').normalize('NFC').replace(/[\x00-\x1f/\\:*?"<>|#\[\]^]/g,'-').replace(/^[. ]+|[. ]+$/g,'');s=Array.from(s).slice(0,max).join('');while(Buffer.byteLength(s)>160)s=Array.from(s).slice(0,-1).join('');return s||'未命名';}
export function within(root,relative){const file=path.resolve(root,relative);if(!file.startsWith(`${path.resolve(root)}${path.sep}`))throw new Error('拒绝越出归档目录的路径');return file;}
export async function atomicWrite(file,content){await fs.mkdir(path.dirname(file),{recursive:true});const temp=`${file}.part-${randomBytes(6).toString('hex')}`;try{await fs.writeFile(temp,content,{flag:'wx',mode:0o600});await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}}
export async function writeJson(file,data){await atomicWrite(file,JSON.stringify(data,null,2)+'\n');}
export async function readJson(file,fallback=null){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
export async function ensureSpace(root,needed=0,reserve=4*GiB){const s=await fs.statfs(root);const available=s.bavail*s.bsize;if(available<needed+reserve){const e=new Error(`磁盘空间不足：可用 ${(available/GiB).toFixed(2)} GiB，需要保留 ${(reserve/GiB).toFixed(1)} GiB`);e.code='LOW_DISK_SPACE';throw e;}return available;}
export function serializable(value){return JSON.parse(JSON.stringify(value,(key,item)=>{if(/authenticationToken|shareKey|oauth|consumerSecret/i.test(key))return undefined;return item;}));}
export function safeError(error){return {code:error?.errorCode??error?.code??'UNKNOWN',parameter:error?.parameter??null,message:String(error?.message||'调用失败').replace(/S=s[^\s"'<>]+/g,'[已隐藏凭证]').slice(0,500)};}
export async function lockArchive(root){await fs.mkdir(root,{recursive:true});const file=path.join(root,'.migration.lock');try{const handle=await fs.open(file,'wx',0o600);await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));await handle.close();}catch(e){if(e.code!=='EEXIST')throw e;const old=await readJson(file,{});let alive=true;try{process.kill(old.pid,0);}catch(err){if(err.code==='ESRCH'||!old.pid)alive=false;else throw err;}if(alive)throw new Error(`迁移进程 ${old.pid} 仍在运行，拒绝重复启动`);await fs.unlink(file);return lockArchive(root);}return ()=>fs.rm(file,{force:true});}
