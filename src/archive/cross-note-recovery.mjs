import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {openArchive,verifyFiles,writeReport} from './migrate.mjs';
import {readJson,writeJson,atomicWrite,within,sha256} from './storage.mjs';
import {hashHex,renderNote} from './render.mjs';

const md5=body=>createHash('md5').update(body).digest('hex');
const info=(relative,body)=>({path:relative,size:Buffer.byteLength(body),sha256:sha256(body)});
const modified=filename=>Object.assign(new Error('本地文件已被编辑，拒绝覆盖：'+filename),{code:'LOCAL_MODIFIED'});
export async function recoverAcrossNotes(root,{backupRoot=null,onEvent=()=>{}}={}) {
 const inventory=await readJson(path.join(root,'迁移记录/inventory.json'));
 if(!inventory)throw new Error('缺少迁移清单');
 const {state,unlock}=await openArchive(root,inventory.accountKey);
 try {
  const byHash=new Map();
  const quality=a=>(a.mime?.startsWith('image/')?4:0)+(a.path.endsWith('.bin')?0:1);
  for(const a of Object.values(state.assets))if(a.kind==='data'&&a.sourceHash&&(!byHash.has(a.sourceHash)||quality(a)>quality(byHash.get(a.sourceHash))))byHash.set(a.sourceHash,a);
  const otherImages=new Map(Object.values(state.remoteAssets||{}).map(a=>[a.path,a]));
  for(const n of Object.values(state.notes))for(const a of n.files||[])if(a.path.startsWith(path.join('附件','内嵌图片')+path.sep))otherImages.set(a.path,a);
  for(const a of otherImages.values()){
   const body=await fs.readFile(within(root,a.path));
   if(sha256(body)!==a.sha256||body.length!==a.size)throw modified(a.path);
   const h=md5(body);const candidate={...a,guid:a.guid||`local-image-${a.sha256}`,kind:'data',sourceHash:h,name:a.name||path.basename(a.path),mime:a.mime||'application/octet-stream'};
   if(!byHash.has(h)||quality(candidate)>quality(byHash.get(h)))byHash.set(h,candidate);
  }
  const notePaths=new Map(Object.values(state.notes).filter(n=>n.mdPath).map(n=>[n.guid.toLowerCase(),n.mdPath]));
  const remotes=new Map(Object.values(state.remoteAssets||{}).map(a=>[a.url,a]));
  const sourceUrls=new Map(remotes);
  const neededUrls=new Set(Object.values(state.notes).flatMap(n=>(n.warnings||[]).filter(w=>w.startsWith('external_image:')).map(w=>w.slice('external_image:'.length))));
  if(neededUrls.size)for(const n of Object.values(state.notes)){
   const metadata=await readJson(within(root,n.rawBase+'.json'));
   for(const r of metadata.resources||[]){const url=r.attributes?.sourceURL;const asset=byHash.get(hashHex(r.data?.bodyHash));if(neededUrls.has(url)&&asset)sourceUrls.set(url,asset);}
  }
  let recovered=0,recoveredExternalImages=0,notes=0;
  for(const [key,record] of Object.entries(state.notes)) {
   if(record.status!=='complete')throw new Error('仍有笔记在下载或失败，先完成主迁移');
   const hashes=[...new Set((record.warnings||[]).filter(w=>w.startsWith('missing_resource:')).map(w=>w.slice('missing_resource:'.length)).filter(h=>byHash.has(h)))];
   const urls=[...new Set((record.warnings||[]).filter(w=>w.startsWith('external_image:')).map(w=>w.slice('external_image:'.length)).filter(url=>sourceUrls.has(url)))];
   if(!hashes.length&&!urls.length)continue;
   if(!await verifyFiles(root,record.files))throw modified(record.mdPath);
   const metadataPath=record.rawBase+'.json';const enmlPath=record.rawBase+'.enml';const htmlPath=record.rawBase+'.html';
   const metadata=await readJson(within(root,metadataPath));const enml=await fs.readFile(within(root,enmlPath));
   if(md5(enml)!==hashHex(metadata.contentHash))throw new Error('原始ENML与源端哈希不符');
   const newAssets=[],newRemotes=[];
   for(const h of hashes) {
    const source=byHash.get(h);const data=await fs.readFile(within(root,source.path));
    if(md5(data)!==h||sha256(data)!==source.sha256||data.length!==source.size)throw new Error('跨笔记复用附件校验失败');
    const guid=`recovered-${record.guid}-${h}`;
    const resource={guid,noteGuid:record.guid,mime:source.mime,data:{bodyHash:{type:'Buffer',data:Array.from(Buffer.from(h,'hex'))},size:data.length},attributes:{fileName:source.name},archiveRecovery:{source:'hash-matched-account-archive',originalResourceGuid:source.guid,originalPath:source.path,md5:h}};
    metadata.resources=[...(metadata.resources||[]),resource];
    metadata.archiveRecoveries=[...(metadata.archiveRecoveries||[]),resource.archiveRecovery];
    const asset={...source,guid,recoveredFromResourceGuid:source.guid};newAssets.push([`${guid}:data:${h}`,asset]);
   }
   for(const url of urls){
    const source=sourceUrls.get(url);const body=await fs.readFile(within(root,source.path));
    if(sha256(body)!==source.sha256||body.length!==source.size)throw new Error('原URL对应的本地图片校验失败');
    const remote={...source,url,finalUrl:url,recoveredFromResourceGuid:source.guid};newRemotes.push([sha256(url),remote]);remotes.set(url,remote);
    metadata.archiveRecoveries=[...(metadata.archiveRecoveries||[]),{source:'source-url-matched-account-archive',url,originalResourceGuid:source.guid,originalPath:source.path}];
   }
   const assets=new Map();
   for(const r of metadata.resources||[]) {
    const h=hashHex(r.data?.bodyHash);const a=byHash.get(h);
    if(a)assets.set(h,{...a,name:r.attributes?.fileName||a.name});
   }
   const rendered=renderNote({...metadata,content:enml.toString('utf8')},{inventory,mdPath:record.mdPath,rawHtmlPath:htmlPath,assets,notePaths,remoteAssets:remotes});
   const changes=[[metadataPath,JSON.stringify(metadata,null,2)+'\n'],[htmlPath,rendered.html],[record.mdPath,rendered.markdown]];
   if(backupRoot)for(const [relative] of changes)await atomicWrite(within(backupRoot,relative),await fs.readFile(within(root,relative)));
   for(const [relative,body] of changes) {
    const expected=record.files.find(f=>f.path===relative);const current=await fs.readFile(within(root,relative));
    if(!expected||sha256(current)!==expected.sha256)throw modified(relative);
    await atomicWrite(within(root,relative),body);
    record.files=record.files.filter(f=>f.path!==relative);record.files.push(info(relative,body));
   }
   for(const [assetKey,asset] of newAssets) {
    state.assets[assetKey]=asset;
    if(!record.files.some(f=>f.path===asset.path))record.files.push({path:asset.path,size:asset.size,sha256:asset.sha256});
   }
   for(const [remoteKey,asset] of newRemotes){state.remoteAssets[remoteKey]=asset;if(!record.files.some(f=>f.path===asset.path))record.files.push({path:asset.path,size:asset.size,sha256:asset.sha256});}
   for(const asset of assets.values())if(!record.files.some(f=>f.path===asset.path))record.files.push({path:asset.path,size:asset.size,sha256:asset.sha256});
   const fixed=new Set(hashes);
   record.warnings=(record.warnings||[]).filter(w=>!(w.startsWith('missing_resource:')&&fixed.has(w.slice('missing_resource:'.length)))&&!hashes.some(h=>w.startsWith('正文资源补取失败：'+h+'；'))&&!urls.some(url=>w==='external_image:'+url||w.startsWith('外链图片下载失败：'+url+'；')));
   record.advisories=[...new Set([...(record.advisories||[]),...hashes.map(h=>'recovered_from_other_account_note:'+h),...urls.map(url=>'recovered_external_image_from_account_archive:'+url)])];
   record.resourceCount=(metadata.resources||[]).length;record.recoveredExternalImages=(record.recoveredExternalImages||0)+urls.length;record.recoveredFromOtherNotes=(record.recoveredFromOtherNotes||0)+hashes.length;record.updatedAt=new Date().toISOString();
   state.updatedAt=record.updatedAt;await writeJson(path.join(root,'迁移记录/state.json'),state);
   notes++;recovered+=hashes.length;recoveredExternalImages+=urls.length;onEvent({event:'cross_note_recovered',guid:record.guid,resources:hashes.length,externalImages:urls.length});
  }
  const report=await writeReport(root,inventory,state,{verify:true});
  return {recoveredReferences:recovered,recoveredExternalImages,affectedNotes:notes,report};
 }finally{await unlock();}
}
