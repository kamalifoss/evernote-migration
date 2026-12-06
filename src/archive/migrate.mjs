import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {GiB,atomicWrite,bytes,ensureSpace,lockArchive,readJson,safeError,safeName,serializable,sha256,within,writeJson} from './storage.mjs';
import {hashHex,listExternalImages,listMediaHashes,inlineImages,extractMindMap,notePath,renderNote,relativeUrl} from './render.mjs';
import {downloadRemote} from './remote-media.mjs';
const md5=b=>createHash('md5').update(b).digest('hex');
const extMap={'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp','image/svg+xml':'svg','image/heic':'heic','application/pdf':'pdf','audio/mpeg':'mp3','audio/mp4':'m4a','audio/wav':'wav','audio/amr':'amr','video/mp4':'mp4','text/plain':'txt','application/zip':'zip'};
function extension(resource){return extMap[resource.mime]||path.extname(resource.attributes?.fileName||'').replace(/[^a-zA-Z0-9.]/g,'').slice(1,12)||'bin';}
async function fileInfo(root,relative){const content=await fs.readFile(within(root,relative));return {path:relative,size:content.length,sha256:sha256(content)};}
export async function verifyFiles(root,files=[]){for(const expected of files){try{const actual=await fileInfo(root,expected.path);if(actual.size!==expected.size||actual.sha256!==expected.sha256)return false;}catch(e){if(e.code==='ENOENT')return false;throw e;}}return true;}
export async function openArchive(root,accountKey){
 const unlock=await lockArchive(root);
 try{
  let state=await readJson(path.join(root,'迁移记录','state.json'));
  if(state&&state.accountKey!==accountKey)throw new Error('目标目录属于其他账户，拒绝混入');
  if(!state){const names=(await fs.readdir(root)).filter(x=>x!=='.migration.lock'&&x!=='.DS_Store');if(names.length)throw new Error('目标目录已有内容且缺少迁移状态，拒绝覆盖');state={schemaVersion:1,accountKey,createdAt:new Date().toISOString(),notes:{},assets:{},remoteAssets:{},scopeErrors:[]};await writeJson(path.join(root,'迁移记录','state.json'),state);}
  return {state,unlock};
 }catch(e){await unlock();throw e;}
}
export async function migrateArchive(source,inventory,root,{limit=Infinity,onEvent=()=>{},reserveBytes=4*GiB,fetchRemote=true,concurrency=3,repairWarnings=false}={}){
 const {state,unlock}=await openArchive(root,inventory.accountKey);
 let saving=Promise.resolve();
 const save=()=>{saving=saving.then(()=>writeJson(path.join(root,'迁移记录','state.json'),state));return saving;};
 const notePaths=new Map();
 for(const [key,note] of Object.entries(inventory.notes)){const existing=state.notes[key]?.mdPath;notePaths.set(note.guid.toLowerCase(),existing||notePath(note,inventory));}
 let processed=0;let skipped=0;let claimed=0;let next=0;let aborted=false;const entries=Object.entries(inventory.notes);
 try{
  if(!inventory.complete)throw new Error('账户盘点不完整，先解决计数差异或权限问题后再迁移');
  await writeJson(path.join(root,'迁移记录','inventory.json'),inventory);
  const worker=async()=>{while(!aborted){const entry=entries[next++];if(!entry)break;const [key,meta]=entry;
   const old=state.notes[key];
   const repair=old&&(typeof repairWarnings==='function'?repairWarnings(old,meta):repairWarnings);
   if(old?.status==='complete'&&old.usn===meta.updateSequenceNum&&!(repair&&(old.warnings?.length||old.unsupported?.length))&&await verifyFiles(root,old.files)){skipped++;continue;}
   if(claimed>=limit)break;claimed++;
   const previousMarkdownFiles=old?.previousMarkdownFiles||old?.files?.filter(x=>x.path.endsWith('.md'))||[];
   if(previousMarkdownFiles.length){for(const f of previousMarkdownFiles){try{const current=await fileInfo(root,f.path);if(current.sha256!==f.sha256){const e=new Error(`本地笔记已被编辑，为避免覆盖停止：${f.path}`);e.code='LOCAL_MODIFIED';throw e;}}catch(e){if(e.code!=='ENOENT')throw e;}}}
   const mdPath=old?.mdPath||notePaths.get(meta.guid.toLowerCase());
   const record={guid:meta.guid,scope:meta.scope,title:meta.title,mdPath,usn:meta.updateSequenceNum,status:'downloading',files:[],previousMarkdownFiles,warnings:[],advisories:[],unsupported:[],startedAt:new Date().toISOString()};state.notes[key]=record;await save();
   const write=async(relative,content)=>{
    if(relative.endsWith('.md')){
     try{
      const current=await fileInfo(root,relative);const expected=previousMarkdownFiles.find(f=>f.path===relative);
      if(current.sha256!==sha256(content)&&(!expected||current.sha256!==expected.sha256)){const e=new Error(`本地笔记在迁移期间被编辑，为避免覆盖停止：${relative}`);e.code='LOCAL_MODIFIED';throw e;}
     }catch(e){if(e.code!=='ENOENT')throw e;}
    }
    await ensureSpace(root,Buffer.byteLength(content),reserveBytes);await atomicWrite(within(root,relative),content);const info=await fileInfo(root,relative);record.files.push(info);return info;};
   const linked=inventory.linked.find(x=>x.guid===meta.scope)||null;
   try{
    await ensureSpace(root,Math.max(0,meta.contentLength||0)*4,reserveBytes);
    const note={...await source.getNote(meta.guid,linked),scope:meta.scope};
    if(note.contentHash&&md5(Buffer.from(note.content||'','utf8'))!==hashHex(note.contentHash))throw new Error('笔记正文校验不一致，已停止本篇');
    if(!note.content&&note.contentLength>0)throw new Error('服务器返回正文为空，不能视为迁移成功');
    const originalResourceGuids=(note.resources||[]).map(r=>r.guid);
    note.resources=[...(note.resources||[])];
    if(source.resourceByHash){const known=new Set(note.resources.map(r=>hashHex(r.data?.bodyHash)));for(const hash of listMediaHashes(note.content)){if(known.has(hash))continue;try{const recovered=await source.resourceByHash(note.guid,hash,linked);note.resources.push(recovered);known.add(hash);record.recoveredResources=(record.recoveredResources||0)+1;}catch(e){record.warnings.push(`正文资源补取失败：${hash}；${safeError(e).code}`);}}}
    const rawBase=path.join('原始数据',safeName(meta.scope),safeName(meta.guid));
    record.rawBase=rawBase;
    if(note.attributes?.applicationData?.keysOnly?.length&&source.applicationData){try{note.attributes.applicationData=await source.applicationData(note.guid,linked);}catch(e){record.warnings.push(`笔记附加数据未读取：${safeError(e).code}`);}}
    for(const r of note.resources||[]){if(r.attributes?.applicationData?.keysOnly?.length&&source.resourceApplicationData){try{r.attributes.applicationData=await source.resourceApplicationData(r.guid,linked);}catch(e){record.warnings.push(`附件附加数据未读取：${r.guid}；${safeError(e).code}`);}}}
    const metadata=serializable({...note,originalResourceGuids,content:undefined,resources:(note.resources||[]).map(r=>({...r,...Object.fromEntries(['data','recognition','alternateData'].map(k=>[k,r[k]?{...r[k],body:undefined}:r[k]]))}))});
    await write(`${rawBase}.json`,JSON.stringify(metadata,null,2)+'\n');
    await write(`${rawBase}.enml`,note.content||'');
    const mindMap=note.attributes?.contentClass==='yinxiang.mindMapping'?extractMindMap(note.content):null;
    if(mindMap)await write(`${rawBase}.mindmap.json`,JSON.stringify(mindMap,null,2)+'\n');
    const assets=new Map();
    for(const resource of note.resources||[]){
     for(const kind of ['data','recognition','alternateData']){
      const description=resource[kind];if(!description||(!description.size&&!description.bodyHash))continue;
      const expected=hashHex(description.bodyHash);const assetKey=`${resource.guid}:${kind}:${expected}`;
      let asset=state.assets[assetKey];
      if(!asset||!await verifyFiles(root,[asset])){
       await ensureSpace(root,description.size||0,reserveBytes);
       const body=bytes(description.body!=null?description.body:await source.resource(resource.guid,kind,linked));
       const sizeMismatch=typeof description.size==='number'&&body.length!==description.size;
       const hashMismatch=expected&&md5(body)!==expected;
       if(kind==='data'&&sizeMismatch)throw new Error(`附件大小不一致：${resource.guid}/${kind}`);
       if(kind==='data'&&hashMismatch)throw new Error(`附件哈希不一致：${resource.guid}/${kind}`);
       if(kind!=='data'&&(sizeMismatch||hashMismatch))record.advisories.push(`provider_derived_metadata_mismatch:${resource.guid}/${kind};declaredSize=${description.size};actualSize=${body.length};declaredHash=${expected};actualHash=${md5(body)}`);
       const relative=path.join('附件',`${kind==='data'?(expected||sha256(body)):sha256(body)}-${kind}.${kind==='data'?extension(resource):kind==='recognition'?'xml':'bin'}`);
       const full=within(root,relative);let existing;
       try{existing=await fs.readFile(full);}catch(e){if(e.code!=='ENOENT')throw e;}
       if(existing&&sha256(existing)!==sha256(body))throw new Error('附件文件名冲突，拒绝覆盖');
       if(!existing)await atomicWrite(full,body);
       asset={...await fileInfo(root,relative),mime:kind==='data'?resource.mime:'application/octet-stream',name:resource.attributes?.fileName||`附件-${resource.guid}.${extension(resource)}`,guid:resource.guid,kind,sourceHash:expected,metadataMismatch:kind!=='data'&&Boolean(sizeMismatch||hashMismatch)};
       state.assets[assetKey]=asset;await save();
      }
      if(asset.metadataMismatch&&!record.advisories.some(x=>x.includes(`${resource.guid}/${kind}`)))record.advisories.push(`provider_derived_metadata_mismatch:${resource.guid}/${kind}`);
      record.files.push({path:asset.path,size:asset.size,sha256:asset.sha256});
      if(kind==='data')assets.set(expected,asset);
     }
    }
    const remotes=new Map();
    for(const uri of inlineImages(note.content)){try{const match=uri.match(/^data:([^;,]+)([^,]*),([\s\S]*)$/i);if(!match)throw new Error('data URI 格式异常');const body=/;base64/i.test(match[2])?Buffer.from(match[3],'base64'):Buffer.from(decodeURIComponent(match[3]),'utf8');await ensureSpace(root,body.length,reserveBytes);const relative=path.join('附件','内嵌图片',`${sha256(body)}.${extension({mime:match[1]})}`);await atomicWrite(within(root,relative),body);const asset={...await fileInfo(root,relative),mime:match[1]};record.files.push(asset);remotes.set(uri,asset);}catch(e){record.warnings.push(`内嵌图片提取失败：${safeError(e).message}`);}}
    for(const url of listExternalImages(note.content)){
     const remoteKey=sha256(url);let asset=state.remoteAssets[remoteKey];
     try{
      if(fetchRemote&&(!asset||!await verifyFiles(root,[asset]))){
       await ensureSpace(root,100*1024**2,reserveBytes);
       const result=await downloadRemote(url);const relative=path.join('附件','外链图片',`${sha256(result.body)}.${extension({mime:result.mime})}`);
       await atomicWrite(within(root,relative),result.body);asset={...await fileInfo(root,relative),mime:result.mime,url,finalUrl:result.finalUrl};state.remoteAssets[remoteKey]=asset;await save();
      }
      if(asset&&await verifyFiles(root,[asset])){remotes.set(url,asset);record.files.push({path:asset.path,size:asset.size,sha256:asset.sha256});}
     }catch(e){record.warnings.push(`外链图片下载失败：${url}；${safeError(e).message}`);}
    }
    const rendered=renderNote(note,{inventory,mdPath,rawHtmlPath:`${rawBase}.html`,assets,notePaths,remoteAssets:remotes});
    await write(`${rawBase}.html`,rendered.html);await write(mdPath,rendered.markdown);
    record.advisories.push(...rendered.warnings.filter(x=>x==='empty_rendered_body'||x.startsWith('unresolved_note_link:')));
    record.warnings.push(...rendered.warnings.filter(x=>x!=='empty_rendered_body'&&!x.startsWith('unresolved_note_link:')));record.unsupported.push(...rendered.unsupported);
    delete record.previousMarkdownFiles;record.usn=note.updateSequenceNum;record.status='complete';record.completedAt=new Date().toISOString();record.sourceActive=note.active!==false;record.resourceCount=note.resources?.length||0;
   }catch(e){record.status='failed';record.error=safeError(e);if([8,9].includes(e.errorCode)||['LOW_DISK_SPACE','LOCAL_MODIFIED'].includes(e.code)){await save();throw e;}}
   processed++;await save();
   onEvent({event:'note_finished',processed,skipped,total:Object.keys(inventory.notes).length,guid:record.guid,status:record.status,resources:record.resourceCount||0,warnings:record.warnings.length});
   if(processed%25===0)await writeReport(root,inventory,state,{verify:false});
  }};
  const outcomes=await Promise.allSettled(Array.from({length:Math.max(1,Math.min(8,concurrency))},()=>worker().catch(e=>{aborted=true;throw e;})));
  const rejected=outcomes.find(x=>x.status==='rejected');if(rejected)throw rejected.reason;
  state.updatedAt=new Date().toISOString();await save();
  const report=await writeReport(root,inventory,state,{verify:true});
  return {processed,skipped,...report};
 }finally{await unlock();}
}
export async function writeReport(root,inventory,state,{verify=true}={}){
 const expected=Object.entries(inventory.notes);const failed=[];const pending=[];const warnings=[];let complete=0;const corrupt=[];
 for(const [key,note] of expected){const record=state.notes[key];if(!record){pending.push({key,title:note.title});continue;}if(['downloading','pending'].includes(record.status)){pending.push({key,title:note.title,reason:record.status});continue;}if(record.status!=='complete'){failed.push({key,title:note.title,error:record.error});continue;}if(record.usn!==note.updateSequenceNum)pending.push({key,title:note.title,reason:'source_changed'});else if(verify&&!await verifyFiles(root,record.files))corrupt.push({key,title:note.title});else complete++;if(record.warnings?.length||record.unsupported?.length)warnings.push({key,title:note.title,warnings:record.warnings,unsupported:record.unsupported});}
 const report={generatedAt:new Date().toISOString(),verified:verify,cloudExpected:(inventory.actualActive||0)+(inventory.actualTrash||0),nativeSupplementCount:inventory.nativeSupplement?.count||0,expected:expected.length,complete,failed:failed.length,pending:pending.length,corrupt:corrupt.length,warningNotes:warnings.length,advisoryNotes:Object.values(state.notes).filter(x=>x.advisories?.length).length,advisories:Object.values(state.notes).filter(x=>x.advisories?.length).map(x=>({guid:x.guid,title:x.title,items:x.advisories})),scopeErrors:inventory.scopeErrors,inventoryComplete:inventory.complete,filesVerified:verify&&inventory.complete&&complete===expected.length&&!failed.length&&!pending.length&&!corrupt.length,allCurrentNotesArchived:verify&&inventory.complete&&complete===expected.length&&!warnings.length,failedDetails:failed,pendingDetails:pending,corruptDetails:corrupt,warnings,extraLocalRecords:Object.keys(state.notes).filter(k=>!inventory.notes[k])};
 await writeJson(path.join(root,'迁移记录','report.json'),report);
 const p=['# 印象笔记迁移报告','',`生成时间：${report.generatedAt}`,'',`${inventory.nativeSupplement?'合并清单':'云端清单'}：${report.expected} 篇；本地校验通过：${complete} 篇；失败：${failed.length} 篇；待下载或更新：${pending.length} 篇；校验异常：${corrupt.length} 篇。`,'',`含需核对内容的笔记：${warnings.length} 篇；另有 ${report.advisoryNotes} 篇记录了源端空笔记、已有断链或 OCR 元数据不一致等说明，详见 report.json 的 advisories。`,'',report.allCurrentNotesArchived?'当前账户清单中的笔记已全部下载并通过校验。':report.filesVerified?'清单内全部笔记文件已下载并通过校验；源端缺失引用和格式告警见下方、例外清单及最终验收说明。':'迁移尚未完整验收，具体项目见下方及 report.json。','','## 范围说明','',inventory.nativeSupplement?`正文、资源原件、OCR/备用资源、笔记元数据与废纸篓分开保存。本次还包含 ${inventory.nativeSupplement.count} 篇已登录客户端的空间笔记。缓存正文已与源端MD5逐篇校验，源端无法补取的引用、外链图片及历史版本权限例外仍需结合下方清单验收。`:'正文、资源原件、OCR/备用资源（API 返回时）、笔记元数据与废纸篓分开保存。历史版本、客户端本地或未同步内容以及 API 不可读的新类型内容尚未验收，不属于“已全部完成”。','','## 异常与待核对','',...failed.map(x=>`- ${x.title}：${x.error?.message||'失败'}`),...corrupt.map(x=>`- ${x.title}：本地文件校验异常`),...warnings.map(x=>`- ${x.title}：${[...x.warnings,...x.unsupported].join('；')}`)];
 await atomicWrite(path.join(root,'迁移报告.md'),p.join('\n')+'\n');
 const grouped=new Map();for(const [key,note] of expected){const r=state.notes[key];const folder=r?.mdPath?path.dirname(r.mdPath):'尚未迁入';if(!grouped.has(folder))grouped.set(folder,[]);grouped.get(folder).push({note,record:r});}
 const lines=['# 印象笔记全量迁移','','本目录用于完整暂存，按原笔记本保留结构。原始数据和附件原件与阅读副本同时保存。','','[[迁移报告]]','','状态以迁移报告为准；历史清单与技术日志保存在迁移记录目录。'];
 for(const [folder,items] of grouped){lines.push('',`## ${folder}`,'');for(const {note,record} of items)lines.push(record?.status==='complete'?`- [${String(note.title||'未命名').replace(/[\[\]\n]/g,' ')}](<${relativeUrl('00-迁移索引.md',record.mdPath)}>)`:`- ${String(note.title||'未命名').replace(/\n/g,' ')}（待迁移）`);}
 await atomicWrite(path.join(root,'00-迁移索引.md'),lines.join('\n')+'\n');return report;
}
