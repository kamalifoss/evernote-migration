import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {NativeCacheSource} from '../src/archive/native-source.mjs';
import {migrateArchive} from '../src/archive/migrate.mjs';
const hash=b=>createHash('md5').update(b).digest('hex');
async function fixture(t,{fallback=null}={}) {
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'yx-native-test-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const dir=path.join(base,'cache','content','note');await fs.mkdir(dir,{recursive:true});
 const body=Buffer.from('preserved attachment');const text=`<en-note><div>完整原文</div><en-media hash="${hash(body)}" type="image/png"/></en-note>`;
 const bodyFile=path.join(dir,'content.enml');const dataFile=path.join(dir,'asset.png');await fs.writeFile(bodyFile,text);await fs.writeFile(dataFile,body);
 const resource={guid:'asset',mime:'image/png',data:{size:body.length,bodyHash:Buffer.from(hash(body),'hex')},attributes:{fileName:'原图.png'}};
 const note={guid:'note',title:'客户端笔记',scope:'personal',active:true,updateSequenceNum:12,notebookGuid:'book',contentLength:Buffer.byteLength(text),contentHash:Buffer.from(hash(text),'hex'),resources:[resource],attributes:{applicationData:{keysOnly:['source-key']}}};
 const inventory={accountKey:'production:test',complete:true,scopeErrors:[],notebooks:[{guid:'book',name:'原笔记本'}],tags:[],linked:[],notes:{'personal:note':note}};
 const manifest={accountKey:inventory.accountKey,cacheRoot:path.join(base,'cache'),generatedAt:new Date().toISOString(),notes:{note:{bodyFile,contentHash:hash(text),usn:12,resources:['asset']}},resources:{asset:{data:dataFile,metadata:resource,noteGuid:'note'}}};
 const source=new NativeCacheSource(manifest,inventory,{fallback});
 return {base,dir,body,text,note,inventory,manifest,source,bodyFile,dataFile};
}
test('native source preserves canonical content, attachment bytes and API-only metadata',async t=>{
 let calls=0;const f=await fixture(t,{fallback:{applicationData:async id=>{assert.equal(id,'note');calls++;return {fullMap:{'source-key':'原值'}};}}});
 const root=path.join(f.base,'export');const report=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0,fetchRemote:false});
 assert.equal(report.complete,1);assert.equal(report.failed,0);assert.equal(calls,1);
 const state=JSON.parse(await fs.readFile(path.join(root,'迁移记录/state.json'),'utf8'));const r=state.notes['personal:note'];
 assert.equal(await fs.readFile(path.join(root,r.rawBase+'.enml'),'utf8'),f.text);
 const meta=JSON.parse(await fs.readFile(path.join(root,r.rawBase+'.json'),'utf8'));
 assert.equal(meta.attributes.applicationData.fullMap['source-key'],'原值');assert.equal(meta.nativeProvenance.cloudMetadataMatched,true);
 assert.deepEqual(await fs.readFile(path.join(root,Object.values(state.assets)[0].path)),f.body);
});
test('native source refuses a changed cache body or cloud version',async t=>{
 const f=await fixture(t);await fs.writeFile(f.bodyFile,'changed');await assert.rejects(f.source.getNote('note'),/已变化/);
 await fs.writeFile(f.bodyFile,f.text);f.manifest.notes.note.usn=13;await assert.rejects(f.source.getNote('note'),/已变化/);
});
test('cache attachment corruption fails archive verification',async t=>{
 const f=await fixture(t);delete f.note.attributes.applicationData;await fs.writeFile(f.dataFile,Buffer.alloc(f.body.length,65));
 const report=await migrateArchive(f.source,f.inventory,path.join(f.base,'export'),{reserveBytes:0,fetchRemote:false});assert.equal(report.complete,0);assert.equal(report.failed,1);
});
test('native file reads cannot escape the account content directory, including symlinks',async t=>{
 const f=await fixture(t);const outside=path.join(f.base,'unrelated');await fs.writeFile(outside,'private');
 await assert.rejects(f.source.cachedFile(outside),/不在/);
 const link=path.join(f.dir,'link');await fs.symlink(outside,link);await assert.rejects(f.source.cachedFile(link),/不在/);
});
test('an omitted media reference is recovered locally and rechecked by hash',async t=>{
 const f=await fixture(t);f.manifest.notes.note.orphanMedia={[hash(f.body)]:{file:f.dataFile,mime:'image/png',size:f.body.length}};f.manifest.notes.note.resources=[];
 const resource=await f.source.resourceByHash('note',hash(f.body));assert.deepEqual(resource.data.body,f.body);
 await fs.writeFile(f.dataFile,'bad');await assert.rejects(f.source.resourceByHash('note',hash(f.body)),/已变化/);
});

test('selective repair fills API metadata while preserving previously investigated warnings',async t=>{
 const f=await fixture(t);const root=path.join(f.base,'export');
 const first=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0,fetchRemote:false});assert.equal(first.complete,1);assert.equal(first.warningNotes,1);
 const stateFile=path.join(root,'迁移记录/state.json');let state=JSON.parse(await fs.readFile(stateFile,'utf8'));assert.ok(state.notes['personal:note'].warnings[0].includes('NATIVE_CACHE_MISS'));
 let calls=0;f.source.fallback={applicationData:async()=>{calls++;return {fullMap:{'source-key':'完整值'}};}};
 const repairWarnings=r=>(r.warnings||[]).some(w=>w.includes('NATIVE_CACHE_MISS'));
 const second=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0,fetchRemote:false,repairWarnings});assert.equal(second.warningNotes,0);assert.equal(calls,1);
 state=JSON.parse(await fs.readFile(stateFile,'utf8'));state.notes['personal:note'].warnings=['原始来源已确认失效'];await fs.writeFile(stateFile,JSON.stringify(state));
 const third=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0,fetchRemote:false,repairWarnings});assert.equal(third.skipped,1);assert.equal(calls,1);
});
test('identical media cached under another note is reused without a cloud call',async t=>{
 const f=await fixture(t,{fallback:{resourceByHash:async()=>{throw new Error('不应调用API');}}});f.manifest.notes.note.resources=[];
 const resource=await f.source.resourceByHash('note',hash(f.body));assert.deepEqual(resource.data.body,f.body);assert.equal(resource.nativeProvenance.originalResourceGuid,'asset');
});

test('missing source resources are distinguished from retryable API failures',async t=>{
 const f=await fixture(t,{fallback:{resourceByHash:async()=>{throw {name:'EDAMNotFoundException',identifier:'Resource'};}}});
 await assert.rejects(f.source.resourceByHash('note','0'.repeat(32)),e=>e.code==='SOURCE_RESOURCE_NOT_FOUND');
 f.source.fallback.resourceByHash=async()=>{throw {errorCode:19};};
 await assert.rejects(f.source.resourceByHash('note','0'.repeat(32)),e=>e.code==='NATIVE_CACHE_MISS'&&e.message.includes('19'));
 f.source.fallback.applicationData=async()=>{throw {errorCode:3};};
 await assert.rejects(f.source.applicationData('note'),e=>e.code==='NATIVE_CACHE_MISS'&&e.message.includes('3'));
});
