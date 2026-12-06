import Evernote from 'evernote';
import {setTimeout as delay} from 'node:timers/promises';
import {serializable,safeError} from './storage.mjs';

export class ArchiveSource {
 constructor(config,{onEvent=()=>{},minDelayMs=150,sleep=delay}={}){
  this.onEvent=onEvent;this.minDelayMs=minDelayMs;this.sleep=sleep;this.lastCall=0;this.startQueue=Promise.resolve();
  this.client=new Evernote.Client({token:config.accessToken||config.developerToken,sandbox:config.env!=='production',china:true,serviceHost:config.env==='production'?'app.yinxiang.com':'sandbox.yinxiang.com'});
  this.store=this.client.getNoteStore(config.noteStoreUrl||undefined);
  const token=config.accessToken||config.developerToken||'';
  this.accountKey=`${config.env}:${token.match(/(?:^|:)U=([^:]+)/)?.[1]||'unknown'}`;
 }
 async call(store,method,...args){
  if(!/^(get|list|find)/.test(method))throw new Error('归档工具仅允许读取接口');
  for(let attempt=0;attempt<8;attempt++){
   const start=this.startQueue.then(async()=>{await this.sleep(Math.max(0,this.minDelayMs-(Date.now()-this.lastCall)));this.lastCall=Date.now();});this.startQueue=start.catch(()=>{});await start;
   try{return await store[method](...args);}catch(e){
    if([3,8,9,17].includes(e.errorCode))throw e;
    const transient=e.errorCode===19||[4,12].includes(e.errorCode)||/ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ECONNREFUSED/.test(e.code||e.message||'');
    if(!transient||attempt===7)throw e;
    const wait=e.errorCode===19?Math.max(1,e.rateLimitDuration||60)*1000+1000:Math.min(60000,1000*2**attempt);
    this.onEvent({event:'retry_wait',method,waitSeconds:Math.ceil(wait/1000),error:safeError(e)});
    let remaining=wait;while(remaining>0){await this.sleep(Math.min(remaining,30000));remaining-=30000;if(remaining>0)this.onEvent({event:'waiting',method,remainingSeconds:Math.ceil(remaining/1000)});}
   }
  }
 }
 async discover(){
  const notebooks=await this.call(this.store,'listNotebooks');
  const tags=await this.call(this.store,'listTags');
  const linked=await this.call(this.store,'listLinkedNotebooks');
  const searches=await this.call(this.store,'listSearches');
  const spec=new Evernote.NoteStore.NotesMetadataResultSpec({includeTitle:false});
  const active=await this.call(this.store,'findNotesMetadata',new Evernote.NoteStore.NoteFilter({inactive:false}),0,1,spec);
  const trash=await this.call(this.store,'findNotesMetadata',new Evernote.NoteStore.NoteFilter({inactive:true}),0,1,spec);
  return {accountKey:this.accountKey,notebooks:serializable(notebooks),tags:serializable(tags),linked:serializable(linked),searches:serializable(searches),expectedActive:active.totalNotes,expectedTrash:trash.totalNotes};
 }
 async state(linked=null){return this.call(this.store,linked?'getLinkedNotebookSyncState':'getSyncState',...(linked?[linked]:[]));}
 async chunk(cursor,linked=null){
  if(linked)return this.call(this.store,'getLinkedNotebookSyncChunk',linked,cursor,500,true);
  const filter=new Evernote.NoteStore.SyncChunkFilter({includeNotes:true,includeNoteResources:true,includeNoteAttributes:true,includeNotebooks:true,includeTags:true,includeSearches:true,includeResources:false,includeLinkedNotebooks:true,includeExpunged:true});
  return this.call(this.store,'getFilteredSyncChunk',cursor,500,filter);
 }
 noteStore(linked=null){return linked?this.client.getSharedNoteStore(linked):this.store;}
 async getNote(guid,linked=null){return this.call(this.noteStore(linked),'getNote',guid,true,true,true,true);}
 async resourceByHash(noteGuid,hash,linked=null){return this.call(this.noteStore(linked),'getResourceByHash',noteGuid,Buffer.from(hash,'hex'),true,true,true);}
 async applicationData(guid,linked=null){return this.call(this.noteStore(linked),'getNoteApplicationData',guid);}
 async resourceApplicationData(guid,linked=null){return this.call(this.noteStore(linked),'getResourceApplicationData',guid);}
 async resource(guid,kind='data',linked=null){const names={data:'getResourceData',recognition:'getResourceRecognition',alternateData:'getResourceAlternateData'};return this.call(this.noteStore(linked),names[kind],guid);}
}

export async function scanInventory(source,previous=null,{onCheckpoint=async()=>{},onEvent=()=>{}}={}){
 const discovery=await source.discover();
 const inventory={schemaVersion:1,...discovery,notes:{},cursors:{},scopeErrors:[],scannedAt:new Date().toISOString(),complete:false};
 // Full metadata scan each time: catches notebook moves, trash transitions, additions and expunges.
 const scopes=[{key:'personal',linked:null},...discovery.linked.map(x=>({key:x.guid,linked:x}))];
 for(const scope of scopes){
  let cursor=0;let chunks=0;
  try{
   const start=await source.state(scope.linked);
   if(start.updateCount===0){inventory.cursors[scope.key]=0;continue;}
   for(;;){
    const chunk=await source.chunk(cursor,scope.linked);
    for(const note of chunk.notes||[]){const key=`${scope.key}:${note.guid}`;inventory.notes[key]={...serializable(note),scope:scope.key};}
    for(const id of chunk.expungedNotes||[])delete inventory.notes[`${scope.key}:${id}`];
    if(scope.key==='personal'){
     const books=new Map(inventory.notebooks.map(x=>[x.guid,x]));for(const n of chunk.notebooks||[])books.set(n.guid,serializable(n));for(const id of chunk.expungedNotebooks||[])books.delete(id);inventory.notebooks=[...books.values()];
    }
    chunks++;const next=chunk.chunkHighUSN??cursor;inventory.cursors[scope.key]=next;
    onEvent({event:'inventory_chunk',scope:scope.key,chunks,notes:Object.keys(inventory.notes).length,cursor:next,target:chunk.updateCount});
    await onCheckpoint(inventory);
    if(next>=chunk.updateCount)break;
    if(next<=cursor)throw new Error('同步游标未前进，已停止以避免漏项或死循环');
    cursor=next;
    if(chunks>10000)throw new Error('同步分页异常，已停止');
   }
  }catch(e){if([8,9].includes(e.errorCode)||e.code==='LOW_DISK_SPACE')throw e;inventory.scopeErrors.push({scope:scope.key,error:safeError(e)});}
 }
 const personal=Object.values(inventory.notes).filter(x=>x.scope==='personal');
 inventory.actualActive=personal.filter(x=>x.active!==false).length;inventory.actualTrash=personal.filter(x=>x.active===false).length;
 inventory.resourceCount=Object.values(inventory.notes).reduce((n,x)=>n+(x.resources?.length||0),0);
 inventory.bodyBytes=Object.values(inventory.notes).reduce((n,x)=>n+(x.contentLength||0),0);
 const resources=new Map();let specialCount=0;
 for(const n of Object.values(inventory.notes)){if(n.attributes?.contentClass)specialCount++;for(const r of n.resources||[])resources.set(r.data?.bodyHash?JSON.stringify(r.data.bodyHash):r.guid,r);}
 inventory.resourceBytes=[...resources.values()].reduce((n,r)=>n+(r.data?.size||0)+(r.recognition?.size||0)+(r.alternateData?.size||0),0);
 inventory.specialCount=specialCount;
 inventory.complete=!inventory.scopeErrors.length&&inventory.actualActive===discovery.expectedActive&&inventory.actualTrash===discovery.expectedTrash;
 await onCheckpoint(inventory);return inventory;
}
