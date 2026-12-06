import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {NativeCacheSource} from './archive/native-source.mjs';
import {ArchiveSource} from './archive/source.mjs';
import {loadRuntimeConfig} from './config/runtime-config.mjs';
import {migrateArchive} from './archive/migrate.mjs';
import {readJson,safeError} from './archive/storage.mjs';

const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i++) {
 if(['--offline','--no-remote','--repair-cache-misses'].includes(args[i])){options[args[i].slice(2)]=true;continue;}
 if(!['--manifest','--dest','--limit','--concurrency'].includes(args[i])||!args[i+1])throw new Error('参数错误');
 options[args[i].slice(2)]=args[++i];
}
const project=fileURLToPath(new URL('../',import.meta.url));
const log=e=>console.log(JSON.stringify({time:new Date().toISOString(),...e}));
try {
 if(!options.manifest)throw new Error('需要 --manifest');
 const manifest=await readJson(path.resolve(options.manifest));
 const inventory=await readJson(manifest.inventoryFile);
 // Preserve all contents before waiting for API-only ancillary metadata.
 const priority=n=>n.scope!=='personal'?0:((n.attributes?.applicationData?.keysOnly?.length&&!manifest.notes[n.guid]?.applicationData)?2:1);
 inventory.notes=Object.fromEntries(Object.entries(inventory.notes).sort((a,b)=>priority(a[1])-priority(b[1])));
 if(!manifest.validation||manifest.validation.cloudNotesMatched!==inventory.actualActive+inventory.actualTrash)throw new Error('缓存尚未与全部云端笔记对账');
 const config=options.offline?null:loadRuntimeConfig();
 if(config&&(config.env!=='production'||config.source!=='api'))throw new Error('附加数据必须连接正式只读API环境');
 const fallback=config?new ArchiveSource(config,{onEvent:log}):null;
 const source=new NativeCacheSource(manifest,inventory,{fallback});
 if(fallback&&source.accountKey!==fallback.accountKey)throw new Error('客户端账户与API凭证不匹配');
 const root=path.resolve(options.dest||process.env.YINXIANG_ARCHIVE_DIR||path.join(project,'output','archive'));
 const limit=options.limit?Number(options.limit):Infinity;
 const concurrency=Number(options.concurrency||6);
 if(!(limit>0)||!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw new Error('数量或并发参数不合法');
 await fs.mkdir(root,{recursive:true});
 log({event:'native_migration_started',expected:Object.keys(inventory.notes).length,extra:manifest.extraKeys.length,validation:manifest.validation});
 const result=await migrateArchive(source,inventory,root,{limit,concurrency,onEvent:log,fetchRemote:!options['no-remote'],repairWarnings:options['repair-cache-misses']?(r=>(r.warnings||[]).some(w=>w.includes('NATIVE_CACHE_MISS')||(w.startsWith('正文资源补取失败')&&w.endsWith('UNKNOWN')))):false});
 log({event:'native_migration_finished',complete:result.complete,expected:result.expected,failed:result.failed,pending:result.pending,corrupt:result.corrupt,warnings:result.warningNotes});
}catch(error){log({event:'fatal',error:safeError(error)});process.exitCode=1;}
