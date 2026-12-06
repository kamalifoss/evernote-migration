import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {migrateArchive} from '../src/archive/migrate.mjs';
import {recoverAcrossNotes} from '../src/archive/cross-note-recovery.mjs';

async function fixture(t,{inline=false,external=false}={}) {
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'yx-cross-note-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const data=Buffer.from('shared image bytes');const hash=createHash('md5').update(data).digest('hex');
 const make=guid=>{const content=`<en-note><div>${guid}完整正文</div><en-media hash="${hash}" type="image/png"/></en-note>`;return {guid,title:guid,scope:'personal',active:true,updateSequenceNum:1,notebookGuid:'book',content,contentHash:createHash('md5').update(content).digest(),resources:guid==='first'?[]:[{guid:'original-resource',mime:'image/png',data:{size:data.length,bodyHash:Buffer.from(hash,'hex'),body:data},attributes:{fileName:'原图.png'}}]};};
 const notes={first:make('first'),second:make('second')};
 if(inline){notes.second.content=`<en-note><div>内嵌图片</div><img src="data:image/png;base64,${data.toString('base64')}"/></en-note>`;notes.second.contentHash=createHash('md5').update(notes.second.content).digest();notes.second.resources=[];}

 if(external){notes.first.content='<en-note><div>旧文章</div><img src="https://example.com/original.png"/></en-note>';notes.first.contentHash=createHash('md5').update(notes.first.content).digest();notes.second.resources[0].attributes.sourceURL='https://example.com/original.png';}
 const inventory={accountKey:'production:test',complete:true,scopeErrors:[],notebooks:[{guid:'book',name:'笔记本'}],tags:[],linked:[],notes:{'personal:first':notes.first,'personal:second':notes.second}};
 const source={getNote:async id=>notes[id],resourceByHash:async()=>{throw Object.assign(new Error('原笔记资源不存在'),{code:'SOURCE_RESOURCE_NOT_FOUND'});}};
 await migrateArchive(source,inventory,root,{reserveBytes:0,fetchRemote:false});
 return {root,hash,notes};
}
test('cross-note recovery preserves raw ENML and source metadata while restoring the image',async t=>{
 const f=await fixture(t);let state=JSON.parse(await fs.readFile(path.join(f.root,'迁移记录/state.json'),'utf8'));const original=state.notes['personal:first'];const rawBefore=await fs.readFile(path.join(f.root,original.rawBase+'.enml'));
 const result=await recoverAcrossNotes(f.root);assert.equal(result.recoveredReferences,1);assert.equal(result.affectedNotes,1);assert.equal(result.report.failed,0);assert.equal(result.report.warningNotes,0);
 state=JSON.parse(await fs.readFile(path.join(f.root,'迁移记录/state.json'),'utf8'));const record=state.notes['personal:first'];
 assert.deepEqual(await fs.readFile(path.join(f.root,record.rawBase+'.enml')),rawBefore);assert.match(await fs.readFile(path.join(f.root,record.mdPath),'utf8'),/!\[/);
 const metadata=JSON.parse(await fs.readFile(path.join(f.root,record.rawBase+'.json'),'utf8'));assert.deepEqual(metadata.originalResourceGuids,[]);assert.equal(metadata.archiveRecoveries[0].originalResourceGuid,'original-resource');assert.equal(metadata.resources[0].data.body,undefined);
 const second=await recoverAcrossNotes(f.root);assert.equal(second.recoveredReferences,0);
});
test('cross-note recovery refuses to overwrite user edits',async t=>{
 const f=await fixture(t);const state=JSON.parse(await fs.readFile(path.join(f.root,'迁移记录/state.json'),'utf8'));const filename=path.join(f.root,state.notes['personal:first'].mdPath);await fs.writeFile(filename,'用户整理后的笔记');
 await assert.rejects(recoverAcrossNotes(f.root),e=>e.code==='LOCAL_MODIFIED');assert.equal(await fs.readFile(filename,'utf8'),'用户整理后的笔记');
});

test('an identical inline image can also restore a missing media reference',async t=>{
 const f=await fixture(t,{inline:true});const result=await recoverAcrossNotes(f.root);assert.equal(result.recoveredReferences,1);assert.equal(result.report.warningNotes,0);
 const state=JSON.parse(await fs.readFile(path.join(f.root,'迁移记录/state.json'),'utf8'));const note=state.notes['personal:first'];assert.ok(note.files.some(x=>x.path.includes('内嵌图片')));
});

test('a failed external image is restored from an attachment with its exact original URL',async t=>{
 const f=await fixture(t,{external:true});const result=await recoverAcrossNotes(f.root);assert.equal(result.recoveredReferences,0);assert.equal(result.recoveredExternalImages,1);assert.equal(result.report.warningNotes,0);
 const state=JSON.parse(await fs.readFile(path.join(f.root,'迁移记录/state.json'),'utf8'));assert.equal(Object.values(state.remoteAssets)[0].url,'https://example.com/original.png');
 const note=state.notes['personal:first'];const md=await fs.readFile(path.join(f.root,note.mdPath),'utf8');assert.match(md,/!\[/);assert.doesNotMatch(md,/https:\/\/example.com\/original.png/);
});
