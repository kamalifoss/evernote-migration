import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {hashHex} from './render.mjs';

const md5 = value => createHash('md5').update(value).digest('hex');
const cacheMiss=message=>Object.assign(new Error(message),{code:'NATIVE_CACHE_MISS'});
export class NativeCacheSource {
 constructor(manifest, inventory, {fallback=null}={}) {
  if(manifest.accountKey!==inventory.accountKey)throw new Error('客户端缓存与盘点账户不匹配');
  this.manifest=manifest;this.inventory=inventory;this.fallback=fallback;this.accountKey=inventory.accountKey;
  this.notes=new Map(Object.values(inventory.notes).map(n=>[n.guid,n]));
  this.byHash=new Map(Object.values(manifest.resources).map(r=>[hashHex(r.metadata.data.bodyHash),r]));
 }
 async cachedFile(filename) {
  const root=await fs.realpath(path.resolve(this.manifest.cacheRoot,'content'));
  const actual=await fs.realpath(filename);
  if(!actual.startsWith(root+path.sep))throw new Error('缓存文件不在账户笔记内容目录中');
  return fs.readFile(actual);
 }
 async getNote(guid) {
  const entry=this.manifest.notes[guid];const meta=this.notes.get(guid);
  if(!entry||!meta)throw new Error('本地缓存清单缺少笔记');
  const content=await this.cachedFile(entry.bodyFile);
  if(entry.usn!==meta.updateSequenceNum||md5(content)!==entry.contentHash||entry.contentHash!==hashHex(meta.contentHash))throw new Error('缓存正文或版本已变化，拒绝混入旧数据');
  const note=structuredClone(meta);note.content=content.toString('utf8');
  if(entry.applicationData)note.attributes={...note.attributes,applicationData:entry.applicationData};
  note.nativeProvenance={source:'signed-in-desktop-cache',snapshotAt:this.manifest.generatedAt,contentHashVerified:true,cloudMetadataMatched:meta.scope==='personal'};
  for(const r of note.resources||[]) {
   const cached=this.manifest.resources[r.guid];
   if(!cached)throw new Error('缓存附件清单缺失：'+r.guid);
   for(const kind of ['data','recognition','alternateData']) {
    if(r[kind]&&cached[kind])r[kind].body=await this.cachedFile(cached[kind]);
   }
   if(cached.applicationData)r.attributes={...r.attributes,applicationData:cached.applicationData};
  }
  return note;
 }
 async supplement(method,...args) {
  try{return await this.fallback[method](...args);}
  catch(error) {
   if(error?.name==='EDAMNotFoundException'||error?.identifier!==undefined)throw Object.assign(new Error('服务器确认此引用对应的资源不存在'),{code:'SOURCE_RESOURCE_NOT_FOUND'});
   throw cacheMiss('云端补查尚未完成，错误代码：'+(error?.errorCode||error?.code||error?.name||'UNKNOWN'));
  }
 }
 async resource(guid,kind='data',linked=null) {
  const cached=this.manifest.resources[guid];
  if(cached?.[kind])return this.cachedFile(cached[kind]);
  if(this.fallback)return this.supplement('resource',guid,kind,linked);
  throw cacheMiss('缓存缺少资源：'+guid+'/'+kind);
 }
 async resourceByHash(noteGuid,hash,linked=null) {
  const entry=this.manifest.notes[noteGuid];
  for(const guid of entry?.resources||[]) {
   const r=this.manifest.resources[guid];
   if(hashHex(r.metadata.data.bodyHash)===hash) {
    const data=await this.cachedFile(r.data);
    if(md5(data)!==hash)throw new Error('补取附件校验失败');
    return {...structuredClone(r.metadata),data:{...r.metadata.data,body:data}};
   }
  }
  const extra=entry?.orphanMedia?.[hash];
  if(extra) {
   const body=await this.cachedFile(extra.file);
   if(md5(body)!==hash||body.length!==extra.size)throw new Error('缓存中额外引用的附件已变化');
   return {guid:`native-${noteGuid}-${hash}`,noteGuid,mime:extra.mime,data:{bodyHash:Buffer.from(hash,'hex'),size:body.length,body},attributes:{fileName:path.basename(extra.file)},nativeProvenance:{source:'unlisted-desktop-cached-media',md5:hash}};
  }
  const shared=this.byHash.get(hash);
  if(shared) {
   const body=await this.cachedFile(shared.data);
   if(md5(body)!==hash)throw new Error('账户内复用的缓存附件校验失败');
   return {guid:`native-${noteGuid}-${hash}`,noteGuid,mime:shared.metadata.mime,data:{bodyHash:Buffer.from(hash,'hex'),size:body.length,body},attributes:{fileName:shared.metadata.attributes?.fileName},nativeProvenance:{source:'account-cached-identical-media',originalResourceGuid:shared.metadata.guid,md5:hash}};
  }
  if(this.fallback)return this.supplement('resourceByHash',noteGuid,hash,linked);
  throw cacheMiss('缓存缺少正文引用的附件：'+hash);
 }
 async applicationData(guid,linked=null) {
  const app=this.manifest.notes[guid]?.applicationData;
  if(app)return app;
  if(this.fallback)return this.supplement('applicationData',guid,linked);
  throw cacheMiss('客户端未提供笔记附加数据');
 }
 async resourceApplicationData(guid,linked=null) {
  const app=this.manifest.resources[guid]?.applicationData;
  if(app)return app;
  if(this.fallback)return this.supplement('resourceApplicationData',guid,linked);
  throw cacheMiss('客户端未提供附件附加数据');
 }
}
