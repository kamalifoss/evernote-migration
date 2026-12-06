import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {renderNote,notePath} from '../src/archive/render.mjs';
import {migrateArchive} from '../src/archive/migrate.mjs';
import {scanInventory,ArchiveSource} from '../src/archive/source.mjs';
import {isPublicAddress} from '../src/archive/remote-media.mjs';
import {readJson,within} from '../src/archive/storage.mjs';
const guid='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const md5=b=>createHash('md5').update(b).digest();
function fixture(){
 const body=Buffer.from('image-data');
 const resource={guid:'resource-a',data:{size:body.length,bodyHash:md5(body),body},mime:'image/png',attributes:{fileName:'图片.png'}};
 const note={guid,title:'同名/笔记',notebookGuid:'book',tagGuids:['tag'],active:true,updateSequenceNum:3,created:100000,updated:200000,content:`<en-note><div>第一段</div><en-media type="image/png" hash="${md5(body).toString('hex')}"/><div>后面的内容必须保留。</div><a href="evernote:///view/1/s1/${other}/${other}/">另一篇</a><en-todo checked="true"/>完成<table><tr><td>表格内容</td></tr></table></en-note>`,resources:[resource]};
 note.contentLength=Buffer.byteLength(note.content);note.contentHash=md5(Buffer.from(note.content));
 const inventory={schemaVersion:1,accountKey:'production:test',notebooks:[{guid:'book',name:'原笔记本',stack:'分组'}],tags:[{guid:'tag',name:'原标签'}],linked:[],notes:{[`personal:${guid}`]:{...note,scope:'personal'}},scopeErrors:[],complete:true};
 let calls=0;const source={getNote:async()=>{calls++;return note;},resource:async()=>{throw new Error('已含附件正文，不应再次下载');}};
 return {note,inventory,resource,body,source,getCalls:()=>calls};
}
async function temp(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'yx-archive-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}

test('full renderer retains text after self-closing media, tables, links and checkbox state',()=>{
 const f=fixture();const mdPath=notePath({...f.note,scope:'personal'},f.inventory);
 const asset={path:'附件/test.png',mime:'image/png',name:'图片.png'};
 const result=renderNote(f.note,{inventory:f.inventory,mdPath,rawHtmlPath:'原始数据/one.html',assets:new Map([[md5(f.body).toString('hex'),asset]]),notePaths:new Map([[other,'笔记/另一篇.md']])});
 assert.match(result.markdown,/后面的内容必须保留/);assert.match(result.markdown,/表格内容/);assert.match(result.markdown,/!\[图片/);assert.match(result.markdown,/☑/);assert.doesNotMatch(result.markdown,/evernote:\/\/\/view/);assert.match(result.markdown,/source_tags: \["原标签"\]/);assert.deepEqual(result.warnings,[]);
});
test('raw viewing copy strips executable and remote-loading content while raw ENML stays separate',()=>{
 const f=fixture();f.note.content='<en-note><script>alert(1)</script><a href="javascript:alert(1)">文字</a><img src="https://example.com/a.png" onerror="alert(2)"><en-crypt>cipher</en-crypt></en-note>';
 const result=renderNote(f.note,{inventory:f.inventory,mdPath:'笔记/a.md',rawHtmlPath:'原始数据/a.html'});
 assert.doesNotMatch(result.html,/<script|onerror|javascript:/i);assert.ok(result.warnings.some(x=>x.startsWith('external_image:')));assert.ok(result.unsupported.includes('encrypted'));assert.match(result.markdown,/cipher/);
});
test('full migration writes verified resources and resumes without redownloading completed notes',async t=>{
 const f=fixture();const root=await temp(t);
 const one=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0,fetchRemote:false});assert.equal(one.complete,1);assert.equal(f.getCalls(),1);
 const state=await readJson(path.join(root,'迁移记录/state.json'));const record=state.notes[`personal:${guid}`];
 assert.equal(record.status,'complete');assert.deepEqual(await fs.readFile(path.join(root,state.assets[Object.keys(state.assets)[0]].path)),f.body);
 const raw=await readJson(path.join(root,record.rawBase+'.json'));assert.equal(raw.resources[0].data.body,undefined);
 const two=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0,fetchRemote:false});assert.equal(two.skipped,1);assert.equal(f.getCalls(),1);
});
test('missing resource on resume is recovered and rechecked',async t=>{
 const f=fixture();const root=await temp(t);await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});const state=await readJson(path.join(root,'迁移记录/state.json'));await fs.unlink(path.join(root,Object.values(state.assets)[0].path));const next=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});assert.equal(next.complete,1);assert.equal(f.getCalls(),2);
});
test('attachment checksum mismatch never counts the note as completed',async t=>{
 const f=fixture();f.resource.data.body=Buffer.from('bad-data!!');const root=await temp(t);const result=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});assert.equal(result.complete,0);assert.equal(result.failed,1);assert.equal(result.allCurrentNotesArchived,false);
});
test('local edits are preserved and not overwritten during a rerun',async t=>{
 const f=fixture();const root=await temp(t);await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});const state=await readJson(path.join(root,'迁移记录/state.json'));const file=path.join(root,state.notes[`personal:${guid}`].mdPath);await fs.writeFile(file,'用户自己的修改');await assert.rejects(migrateArchive(f.source,f.inventory,root,{reserveBytes:0}),/本地笔记已被编辑/);assert.equal(await fs.readFile(file,'utf8'),'用户自己的修改');
});
test('an unrelated target folder is rejected',async t=>{
 const f=fixture();const root=await temp(t);await fs.writeFile(path.join(root,'user.md'),'keep');await assert.rejects(migrateArchive(f.source,f.inventory,root,{reserveBytes:0}),/拒绝覆盖/);
});
test('inventory traverses all chunks and includes trash separately',async()=>{
 const f=fixture();const source={discover:async()=>({...f.inventory,notes:undefined,expectedActive:1,expectedTrash:1}),state:async()=>({updateCount:4}),chunk:async cursor=>cursor===0?{notes:[f.note],chunkHighUSN:3,updateCount:4}:{notes:[{...f.note,guid:other,active:false,updateSequenceNum:4}],chunkHighUSN:4,updateCount:4}};
 const result=await scanInventory(source);assert.equal(result.complete,true);assert.equal(result.actualActive,1);assert.equal(result.actualTrash,1);assert.equal(Object.keys(result.notes).length,2);
});
test('inventory count mismatch stays incomplete',async()=>{
 const source={discover:async()=>({accountKey:'test',notebooks:[],tags:[],linked:[],expectedActive:9,expectedTrash:0}),state:async()=>({updateCount:1}),chunk:async()=>({notes:[],chunkHighUSN:1,updateCount:1})};assert.equal((await scanInventory(source)).complete,false);
});
test('source rejects every mutation API',async()=>{
 const source=new ArchiveSource({env:'production',developerToken:'S=s1:U=test:E=ff'});await assert.rejects(source.call({},'deleteNote','anything'),/仅允许读取/);
});
test('private and loopback image hosts are blocked',()=>{for(const ip of ['127.0.0.1','10.0.0.1','192.168.1.1','172.16.0.1','169.254.169.254','::1','::ffff:127.0.0.1'])assert.equal(isPublicAddress(ip),false);assert.equal(isPublicAddress('8.8.8.8'),true);});
test('file paths cannot escape destination and same titles stay distinct',()=>{assert.throws(()=>within('/tmp/test','../../private'),/越出/);const f=fixture();assert.notEqual(notePath(f.note,f.inventory),notePath({...f.note,guid:other},f.inventory));});

test('mind map outlines preserve nested labels and embedded SVG is extracted',async t=>{
 const f=fixture();f.note.resources=[];f.note.attributes={contentClass:'yinxiang.mindMapping'};f.note.content='<en-note><img src="data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E"/><center>{&quot;name&quot;:&quot;根节点&quot;,&quot;children&quot;:[{&quot;name&quot;:&quot;子节点&quot;}]}</center></en-note>';f.note.contentHash=md5(Buffer.from(f.note.content));const root=await temp(t);const r=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});assert.equal(r.failed,0);const state=await readJson(path.join(root,'迁移记录/state.json'));const record=state.notes[`personal:${guid}`];const text=await fs.readFile(path.join(root,record.mdPath),'utf8');assert.match(text,/根节点/);assert.match(text,/子节点/);assert.doesNotMatch(text,/data:image/);assert.ok(record.files.some(x=>x.path.endsWith('.mindmap.json')));
});

test('provider OCR metadata mismatch is preserved with actual bytes and a separate advisory',async t=>{
 const f=fixture();const actual=Buffer.from('<ocr>actual</ocr>');f.resource.recognition={size:999,bodyHash:md5(Buffer.from('declared')),body:actual};const root=await temp(t);const r=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});assert.equal(r.failed,0);assert.equal(r.complete,1);assert.equal(r.advisoryNotes,1);const state=await readJson(path.join(root,'迁移记录/state.json'));const asset=Object.values(state.assets).find(x=>x.kind==='recognition');assert.equal(asset.metadataMismatch,true);assert.deepEqual(await fs.readFile(path.join(root,asset.path)),actual);
});
test('bounded concurrent downloads keep state consistent and respect a sample limit',async t=>{
 const f=fixture();f.inventory.notes={};for(let n=0;n<7;n++){const id=`33333333-3333-4333-8333-${String(n).padStart(12,'0')}`;f.inventory.notes[`personal:${id}`]={...f.note,guid:id,scope:'personal'};}
 let active=0,max=0;const source={getNote:async id=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,10));active--;return {...f.note,guid:id};}};
 const root=await temp(t);const r=await migrateArchive(source,f.inventory,root,{reserveBytes:0,limit:4,concurrency:3});assert.equal(r.complete,4);assert.equal(r.pending,3);assert.ok(max>1&&max<=3);assert.equal(r.failed,0);const state=await readJson(path.join(root,'迁移记录/state.json'));assert.equal(Object.keys(state.notes).length,4);
});

test('image MIME sniffing recognises binary downloads without trusting an octet-stream header',async()=>{
 const {sniffImageMime}=await import('../src/archive/remote-media.mjs');assert.equal(sniffImageMime(Buffer.from([255,216,255,224,0])), 'image/jpeg');assert.equal(sniffImageMime(Buffer.from('<html>login page</html>')),null);assert.equal(sniffImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),'image/svg+xml');
});

test('media omitted by getNote is recovered by the binary hash endpoint',async t=>{
 const f=fixture();const resource=f.resource;f.note.resources=[];f.source.resourceByHash=async(noteGuid,hash)=>{assert.equal(noteGuid,guid);assert.equal(hash,md5(f.body).toString('hex'));return resource;};const root=await temp(t);const r=await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});assert.equal(r.failed,0);assert.equal(r.warningNotes,0);const state=await readJson(path.join(root,'迁移记录/state.json'));assert.equal(state.notes[`personal:${guid}`].recoveredResources,1);
});

test('parallel API calls are paced by a shared start queue',async()=>{
 const source=new ArchiveSource({env:'production',developerToken:'S=s1:U=test:E=ff'},{minDelayMs:15});const times=[];const store={getFake:async()=>{times.push(Date.now());return true;}};await Promise.all(Array.from({length:5},()=>source.call(store,'getFake')));assert.equal(times.length,5);for(let n=1;n<times.length;n++)assert.ok(times[n]-times[n-1]>=12);
});

test('edits made while a note refresh is waiting are preserved',async t=>{
 const f=fixture();const root=await temp(t);await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});
 const state=await readJson(path.join(root,'迁移记录/state.json'));const md=state.notes[`personal:${guid}`].mdPath;
 f.source.getNote=async()=>{await fs.writeFile(path.join(root,md),'等待补查时用户写下的新内容');return f.note;};
 state.notes[`personal:${guid}`].warnings=['needs refresh'];await fs.writeFile(path.join(root,'迁移记录/state.json'),JSON.stringify(state));
 await assert.rejects(migrateArchive(f.source,f.inventory,root,{reserveBytes:0,repairWarnings:true}),/被编辑/);
 assert.equal(await fs.readFile(path.join(root,md),'utf8'),'等待补查时用户写下的新内容');
});
test('a paused refresh retains the prior markdown checksum for resume protection',async t=>{
 const f=fixture();const root=await temp(t);await migrateArchive(f.source,f.inventory,root,{reserveBytes:0});
 const stateFile=path.join(root,'迁移记录/state.json');const state=await readJson(stateFile);const r=state.notes[`personal:${guid}`];
 r.previousMarkdownFiles=r.files.filter(x=>x.path.endsWith('.md'));r.files=[];r.status='downloading';await fs.writeFile(stateFile,JSON.stringify(state));
 await fs.writeFile(path.join(root,r.mdPath),'中断后用户整理的内容');await assert.rejects(migrateArchive(f.source,f.inventory,root,{reserveBytes:0}),/已被编辑/);
 assert.equal(await fs.readFile(path.join(root,r.mdPath),'utf8'),'中断后用户整理的内容');
});

test('leading whitespace does not prevent an external image from being archived',async()=>{
 const {listExternalImages}=await import('../src/archive/render.mjs');const f=fixture();const original='<en-note><div>正文</div><img src=" https://example.com/image.png"/></en-note>';f.note.content=original;
 assert.deepEqual(listExternalImages(original),['https://example.com/image.png']);
 const result=renderNote(f.note,{inventory:f.inventory,mdPath:'笔记/a.md',rawHtmlPath:'原始数据/a.html',remoteAssets:new Map([['https://example.com/image.png',{path:'附件/image.png',mime:'image/png'}]])});
 assert.match(result.markdown,/image.png/);assert.deepEqual(result.warnings,[]);assert.equal(f.note.content,original);
});
