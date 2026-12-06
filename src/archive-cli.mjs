import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadRuntimeConfig} from './config/runtime-config.mjs';
import {ArchiveSource,scanInventory} from './archive/source.mjs';
import {migrateArchive,openArchive,writeReport} from './archive/migrate.mjs';
import {GiB,ensureSpace,readJson,safeError,writeJson} from './archive/storage.mjs';

const args=process.argv.slice(2);const command=args.shift()||'inventory';
const options={};for(let n=0;n<args.length;n++){const a=args[n];if(a==='--no-remote'){options.noRemote=true;continue;}if(a==='--repair-warnings'){options.repairWarnings=true;continue;}if(!['--dest','--inventory','--limit','--reserve-gib','--concurrency'].includes(a)||!args[n+1])throw new Error(`参数错误：${a}`);options[a.slice(2)]=args[++n];}
const projectRoot=fileURLToPath(new URL('../',import.meta.url));
const root=path.resolve(options.dest||process.env.YINXIANG_ARCHIVE_DIR||path.join(projectRoot,'output','archive'));
const log=e=>console.log(JSON.stringify({time:new Date().toISOString(),...e}));
const reserve=options['reserve-gib']===undefined?4*GiB:Number(options['reserve-gib'])*GiB;
const concurrency=Number(options.concurrency||3);if(!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw new Error('并发数应为 1 到 8');
const limit=options.limit===undefined?Infinity:Number(options.limit);
if(!Number.isFinite(reserve)||reserve<0||!(limit>0))throw new Error('空间保留值和数量参数不合法');
async function inventory(source){
 const {unlock}=await openArchive(root,source.accountKey);
 try{
  const result=await scanInventory(source,null,{onEvent:log,onCheckpoint:i=>writeJson(path.join(root,'迁移记录','inventory.json'),i)});
  await writeReport(root,result,await readJson(path.join(root,'迁移记录','state.json')),{verify:false});
  log({event:'inventory_complete',complete:result.complete,active:result.actualActive,trash:result.actualTrash,resources:result.resourceCount,resourceGiB:result.resourceBytes/GiB,bodyMiB:result.bodyBytes/1024**2,special:result.specialCount});return result;
 }finally{await unlock();}
}
try{
 if(command==='verify'){
  const i=await readJson(path.join(root,'迁移记录','inventory.json'));if(!i)throw new Error('尚无盘点记录');const {state,unlock}=await openArchive(root,i.accountKey);try{const r=await writeReport(root,i,state,{verify:true});log({event:'verified',complete:r.complete,pending:r.pending,failed:r.failed,corrupt:r.corrupt,warnings:r.warningNotes});}finally{await unlock();}
 }else{
  const config=loadRuntimeConfig();if(config.source!=='api'||config.env!=='production')throw new Error('全量归档必须连接印象笔记正式 API 环境');
  const source=new ArchiveSource(config,{onEvent:log});
  if(command==='inventory')await inventory(source);
  else if(command==='run'){
   let i=options.inventory?await readJson(path.resolve(options.inventory)):await readJson(path.join(root,'迁移记录','inventory.json'));
   if(!i||!i.complete)i=await inventory(source);
   if(i.accountKey!==source.accountKey)throw new Error('盘点清单与当前凭证不属于同一账户');
   await fs.mkdir(root,{recursive:true});const free=await ensureSpace(root,0,reserve);
   if(free<reserve+i.resourceBytes*1.3+i.bodyBytes*5)throw new Error('全量估算超出当前磁盘空间，未开始下载');
   for(let pass=1;pass<=3;pass++){
    const result=await migrateArchive(source,i,root,{limit,reserveBytes:reserve,onEvent:log,fetchRemote:!options.noRemote,concurrency,repairWarnings:Boolean(options.repairWarnings)});
    log({event:'migration_pass_finished',pass,complete:result.complete,expected:result.expected,failed:result.failed,pending:result.pending,corrupt:result.corrupt,warnings:result.warningNotes});
    if(Number.isFinite(limit))break;
    const fresh=await inventory(source);
    const unchanged=fresh.complete&&JSON.stringify(fresh.cursors)===JSON.stringify(i.cursors)&&Object.keys(fresh.notes).length===Object.keys(i.notes).length;
    i=fresh;
    if(unchanged){const state=await readJson(path.join(root,'迁移记录','state.json'));const report=await writeReport(root,i,state,{verify:true});log({event:'migration_finished',complete:report.complete,expected:report.expected,failed:report.failed,pending:report.pending,corrupt:report.corrupt,warnings:report.warningNotes});break;}
    if(pass===3)log({event:'source_still_changing',message:'账户仍有更新，保留进度；再次运行会继续补齐'});
   }
  }else throw new Error('可用命令：inventory、run、verify');
 }
}catch(error){log({event:'fatal',error:safeError(error)});process.exitCode=1;}
