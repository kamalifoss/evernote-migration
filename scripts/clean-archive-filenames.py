#!/usr/bin/env python3
"""Remove archive GUID filename suffixes without regenerating any note body.
Dry-run by default; --apply makes an exclusive, backed-up, journaled change.
"""
import argparse, collections, datetime, hashlib, html, json, os, pathlib, posixpath, re, stat, tempfile, unicodedata, urllib.parse, zipfile

P = pathlib.Path
GUID = r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
def sha(data): return hashlib.sha256(data).hexdigest()
def norm(s): return unicodedata.normalize('NFC', str(s)).casefold()
def dump(d): return (json.dumps(d, ensure_ascii=False, indent=2)+'\n').encode()
def fingerprint(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024), b''): h.update(b)
    return h.hexdigest()
def atomic(p, data):
    fd,t=tempfile.mkstemp(prefix=p.name+'.part-',dir=str(p.parent))
    try:
        with os.fdopen(fd,'wb') as f: f.write(data)
        os.replace(t,p)
    finally:
        if os.path.exists(t): os.unlink(t)

def mapping_for(root,state,inventory):
    groups=collections.defaultdict(list)
    for key,n in state['notes'].items():
        old=P(n['mdPath']); suffix='--'+n['guid']
        if not old.stem.lower().endswith(suffix.lower()): continue
        stem=old.stem[:-len(suffix)]
        groups[norm(old.parent/(stem+'.md'))].append((key,n,old,stem))
    moving={norm(n['mdPath']) for ns in groups.values() for _,n,_,_ in ns}
    used={norm(p.relative_to(root)) for p in (root/'笔记').rglob('*') if norm(p.relative_to(root)) not in moving}
    reserved=set(groups)
    out=[]
    for group,items in sorted(groups.items()):
        items.sort(key=lambda x:(inventory['notes'].get(x[0],{}).get('created') or 0, x[1]['guid']))
        for index,(key,n,old,stem) in enumerate(items):
            num=1 if index==0 else 2
            while True:
                new=old.with_name(stem+('' if num==1 else '（%d）'%num)+'.md')
                k=norm(new)
                if k not in used and (num==1 or k not in reserved): break
                num+=1
            used.add(k)
            out.append(dict(key=key,guid=n['guid'],old=str(old),new=str(new),duplicateNumber=num))
    assert len({norm(x['new']) for x in out})==len(out)
    return out, sum(len(ns)>1 for ns in groups.values())

class LinkRewriter:
    def __init__(self,vault,root,mapping):
        self.vault=vault; self.root=root
        self.bybase={norm(P(x['old']).name):x for x in mapping}
        assert len(self.bybase)==len(mapping), 'old GUID filename unexpectedly ambiguous'
        self.refs=[]
    def target(self,value,source,wiki=False,attribute=False):
        if not re.search(GUID,value): return value
        original=value
        if attribute: value=html.unescape(value)
        else: value=re.sub(r'\\([\\()\[\] <>])',r'\1',value)
        if wiki:
            link,sep,alias=value.partition('|'); pathpart,anchor,tail=link.partition('#')
        else:
            pathpart,anchor,tail=value.partition('#'); sep=alias=''
        if re.match(r'^[A-Za-z][A-Za-z0-9+.-]*:',pathpart) and not pathpart.startswith('file://'): return original
        file_url=pathpart.startswith('file://')
        decoded=urllib.parse.unquote(urllib.parse.urlsplit(pathpart).path) if file_url else urllib.parse.unquote(pathpart)
        leaf=posixpath.basename(decoded)
        extensionless=wiki and not leaf.lower().endswith('.md')
        item=self.bybase.get(norm(leaf+('.md' if extensionless else '')))
        if not item: return original
        absolute=self.root/item['old']
        if extensionless: absolute=absolute.with_suffix('')
        candidates=[P(os.path.normpath(str(source.parent/decoded))), P(os.path.normpath(str(self.vault/decoded))), P(os.path.normpath(str(self.root/decoded)))]
        if decoded.startswith('/'): candidates.append(P(decoded))
        if not (wiki and '/' not in decoded) and not any(norm(p)==norm(absolute) for p in candidates): return original
        newbase=P(item['new']).stem if extensionless else P(item['new']).name
        prefix=pathpart[:pathpart.rfind('/')+1]
        newpath=prefix+(newbase if wiki else urllib.parse.quote(newbase,safe='-._~'))
        result=newpath+(anchor+tail if anchor else '')+(sep+alias if sep else '')
        self.refs.append((str(source),item['new']))
        return html.escape(result,quote=True) if attribute else result
    def text(self,text,source):
        if not re.search(GUID,text): return text
        text=re.sub(r'(\[\[)([^\]\n]+)(\]\])',lambda m:m[1]+self.target(m[2],source,wiki=True)+m[3],text)
        # HTML attributes, including HTML tables retained in Markdown.
        text=re.sub(r'(\b(?:href|src)\s*=\s*)([\"\'])(.*?)(\2)',lambda m:m[1]+m[2]+self.target(m[3],source,attribute=True)+m[4],text,flags=re.I)
        # Markdown inline destinations: angle-bracket form or balanced parentheses.
        pieces=[]; last=0
        for m in re.finditer(r'\]\(\s*',text):
            start=m.end()
            if start<last: continue
            if start<len(text) and text[start]=='<':
                end=text.find('>',start+1)
                if end<0: continue
                a,b=start+1,end
            else:
                a=start; b=start; depth=0
                while b<len(text):
                    c=text[b]
                    if c=='\\' and b+1<len(text): b+=2;continue
                    if c=='(':depth+=1
                    elif c==')':
                        if depth==0:break
                        depth-=1
                    elif c.isspace() and depth==0:break
                    b+=1
            replacement=self.target(text[a:b],source)
            if replacement!=text[a:b]: pieces.extend([text[last:a],replacement]);last=b
        if pieces: text=''.join(pieces)+text[last:]
        text=re.sub(r'(?m)^(\s*\[[^\]\n]+\]:\s*)(<[^>]+>|\S+)',lambda m:m[1]+('<'+self.target(m[2][1:-1],source)+'>' if m[2].startswith('<') else self.target(m[2],source)),text)
        return text

def recursive_paths(obj,paths):
    if isinstance(obj,dict): return {k:recursive_paths(v,paths) for k,v in obj.items()}
    if isinstance(obj,list): return [recursive_paths(v,paths) for v in obj]
    if isinstance(obj,str):return paths.get(obj,obj)
    return obj

def run(args):
    root=P(args.root).resolve();vault=P(args.vault).resolve();audit=P(args.audit).resolve()
    stamp=datetime.datetime.now(datetime.timezone.utc).isoformat();audit.mkdir(parents=True,exist_ok=True,mode=0o700)
    state_path=root/'迁移记录/state.json';state_original=state_path.read_bytes();state=json.loads(state_original)
    inventory=json.loads((root/'迁移记录/inventory.json').read_bytes())
    assert not (root/'.migration.lock').exists(), 'archive is locked'
    assert all(n['status']=='complete' for n in state['notes'].values())
    mapping,groups=mapping_for(root,state,inventory)
    if not mapping:print(json.dumps({'status':'already_clean','notes':len(state['notes'])}));return
    targets={x['old']:x['new'] for x in mapping}
    rewriter=LinkRewriter(vault,root,mapping);ops={};manual=[];preserved={};checked=0
    def add(p,data,dest=None):
        p=P(p);assert not p.is_symlink(), 'refuse symlink mutation: '+str(p)
        before=p.read_bytes();dest=dest or p
        if data!=before or dest!=p:ops[str(p)]={'source':p,'dest':dest,'before':before,'data':data,'sha':sha(before)}
    # Validate ledger before altering anything. User-edited MD/HTML bytes are kept.
    files={}
    for n in state['notes'].values():
        for f in n['files']:
            old=files.setdefault(f['path'],f)
            assert (old['sha256'],old['size'])==(f['sha256'],f['size'])
    for rel,f in files.items():
        p=root/rel;actual=fingerprint(p);checked+=1
        if actual!=f['sha256'] or p.stat().st_size!=f['size']:
            if p.suffix.lower() in ('.md','.html'):manual.append(rel)
            else:raise RuntimeError('non-reading source file changed: '+rel)
        if p.suffix.lower() not in ('.md','.html'):preserved[rel]=actual
    print(json.dumps({'phase':'source_validated','files':checked,'manualReadingFiles':len(manual)},ensure_ascii=False),flush=True)
    # No raw ENML/JSON is rendered anew. Only link destinations in reading copies change.
    for rel in files:
        p=root/rel
        if p.suffix.lower() in ('.md','.html'):
            original=p.read_bytes().decode();updated=rewriter.text(original,p)
            if p.suffix.lower()=='.md':
                before_front=re.match(r'\A---\r?\n.*?\r?\n---(?:\r?\n|$)',original,re.S);after_front=re.match(r'\A---\r?\n.*?\r?\n---(?:\r?\n|$)',updated,re.S)
                before_front=before_front[0] if before_front else '';after_front=after_front[0] if after_front else ''
                assert before_front==after_front, 'frontmatter changed'
            add(p,updated.encode(),root/targets[rel] if rel in targets else p)
    for p in root.glob('*.md'):add(p,rewriter.text(p.read_bytes().decode(),p).encode())
    # Scan active Markdown/HTML/canvas documents in the rest of the vault for backlinks.
    # Project output/backups retain their historical evidence and are not live notes.
    project=P(args.project).resolve();external=0
    for folder,dirs,names in os.walk(vault,followlinks=False):
        d=P(folder)
        dirs[:]=[n for n in dirs if not n.startswith('.') and n not in ('node_modules','__pycache__') and (d/n).resolve() not in (root,project) and not re.search(r'backup|备份',n,re.I)]
        for name in names:
            p=d/name
            if p.is_symlink() or p.suffix.lower() not in ('.md','.html','.canvas'):continue
            data=p.read_bytes()
            if not re.search(GUID.encode(),data):continue
            if p.suffix.lower()=='.canvas':
                values={str(P(root.relative_to(vault))/k):str(P(root.relative_to(vault))/v) for k,v in targets.items()}
                old=json.loads(data);new=recursive_paths(old,values);result=dump(new) if new!=old else data
            else:result=rewriter.text(data.decode(),p).encode()
            if result!=data:add(p,result);external+=1
    # Exact path fields in live metadata (GUID identity and source text stay intact).
    path_values=dict(targets)
    for k,v in targets.items():
        path_values[str(root/k)]=str(root/v)
        path_values[str(root.relative_to(vault)/k)]=str(root.relative_to(vault)/v)
    state=recursive_paths(state,path_values)
    for n in state['notes'].values():
        for f in n['files']:
            old=next((k for k,v in targets.items() if v==f['path']),f['path']) if f['path'].endswith('.md') else f['path']
            op=ops.get(str(root/old));data=op['data'] if op else None
            if data is None and old in manual:data=(root/old).read_bytes()
            if data is not None:f.update(size=len(data),sha256=sha(data))
    summary={'status':'completed','completedAt':stamp,'renamedNotes':len(mapping),'duplicateGroups':groups,'numberedFiles':sum(x['duplicateNumber']>1 for x in mapping),'updatedLinkDestinations':len(rewriter.refs),'externalBacklinkFiles':external,'manualReadingFilesPreserved':manual,'sourceNoteIdsPreserved':True,'sourceFilesUnchanged':len(preserved),'sourceFilesSha256Verified':True,'fileLedgerSha256Verified':True,'backup':str(audit/'before.zip'),'mappingFile':'迁移记录/文件名整理映射.json'}
    state['updatedAt']=stamp;state['filenameCleanup']={k:summary[k] for k in ('completedAt','renamedNotes','mappingFile','sourceNoteIdsPreserved')}
    add(state_path,dump(state))
    for p in (root/'迁移记录').glob('*.json'):
        if p==state_path:continue
        old=json.loads(p.read_bytes());new=recursive_paths(old,path_values)
        if p.name=='最终验收.json':new['localFilenameCleanup']=summary;new['validation']['fileValidationAt']=stamp
        if p.name=='report.json':new['localFilenameCleanup']=summary
        if old!=new:add(p,dump(new))
    for name in ('bookmarks.json','workspace.json','workspace-mobile.json'):
        p=vault/'.obsidian'/name
        if not p.exists():continue
        old=json.loads(p.read_bytes());new=recursive_paths(old,path_values)
        if old!=new:add(p,dump(new))
    # Record current GUIDs explicitly rather than relying on a source rendering operation.
    for x in mapping:
        op=ops[str(root/x['old'])]
        assert re.search(r'^source_note_id:\s*[\"\']?'+re.escape(x['guid'])+r'[\"\']?\s*$',op['data'].decode(),re.M|re.I),x['old']
    note='\n已整理本地文件名：移除 %s 篇笔记文件名末尾的长编号，完整编号继续保留在 `source_note_id` 属性中。同目录重名用“标题（2）”等数字后缀区分，索引、内部链接和迁移状态已同步更新。详见 [[文件名整理说明]]。\n'%len(mapping)
    p=root/'迁移完成说明.md';current=ops.get(str(p),{}).get('data',p.read_bytes());add(p,current+note.encode())
    report={'schemaVersion':1,**summary,'mapping':mapping}
    (audit/'plan.json').write_bytes(dump(report))
    (audit/'summary.json').write_bytes(dump({**summary,'status':'dry_run' if not args.apply else 'prepared','plannedFileOperations':len(ops)}))
    print(json.dumps({'phase':'plan','rename':len(mapping),'duplicateGroups':groups,'numberedFiles':summary['numberedFiles'],'linkDestinations':len(rewriter.refs),'externalBacklinkFiles':external,'operations':len(ops),'apply':args.apply},ensure_ascii=False),flush=True)
    if not args.apply:return
    lock=root/'.migration.lock';fd=os.open(str(lock),os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    os.write(fd,dump({'pid':os.getpid(),'operation':'filename-cleanup','startedAt':stamp}));os.close(fd)
    try:
        for op in ops.values():
            assert fingerprint(op['source'])==op['sha'],'file edited during planning: '+str(op['source'])
            if op['dest']!=op['source']:assert not op['dest'].exists(), 'destination exists: '+str(op['dest'])
        with zipfile.ZipFile(str(audit/'before.zip'),'x',compression=zipfile.ZIP_DEFLATED) as z:
            for op in ops.values():z.writestr(str(op['source'].relative_to(vault)),op['before'])
        journal=(audit/'journal.jsonl').open('a')
        # State is committed after all reading copies and metadata paths exist.
        ordered=sorted(ops.values(),key=lambda op:op['source']==state_path)
        for op in ordered:
            p=op['source'];dest=op['dest']
            assert fingerprint(p)==op['sha'],'file edited while applying: '+str(p)
            if dest!=p:
                fd=os.open(str(dest),os.O_CREAT|os.O_EXCL|os.O_WRONLY,stat.S_IMODE(p.stat().st_mode))
                with os.fdopen(fd,'wb') as f:f.write(op['data'])
                assert fingerprint(p)==op['sha'],'source changed during rename; both copies preserved: '+str(p)
                p.unlink()
            else:atomic(p,op['data'])
            journal.write(json.dumps({'old':str(p.relative_to(vault)),'new':str(dest.relative_to(vault)),'before':op['sha'],'after':sha(op['data'])},ensure_ascii=False)+'\n');journal.flush()
        journal.close()
        for name,data in [('文件名整理映射.json',report),('文件名整理报告.json',summary)]:
            p=root/'迁移记录'/name
            with p.open('xb') as f:f.write(dump(data))
        doc=('# 印象笔记文件名整理说明\n\n已整理 %d 篇笔记的文件名，去掉迁移时追加的 GUID 长编号。每篇笔记的 `source_note_id` 属性保持原样，可继续回查印象笔记来源。\n\n同目录有 %d 组重名，使用“标题”“标题（2）”“标题（3）”区分，共 %d 篇添加了数字后缀。笔记本文件夹和原始数据的命名保持原样；只整理阅读笔记的文件名。\n\n已更新 %d 处笔记、HTML 副本、索引及例外清单中的链接，并同步迁移状态和文件校验记录。改名前后的完整映射在 `迁移记录/文件名整理映射.json`；原文件已备份为 `%s`，可配合该目录中的操作日志恢复。所有正文属性保留，原始 ENML、元数据与附件逐一 SHA-256 复核通过。\n\n从 [[00-迁移索引]] 继续浏览。\n'%(len(mapping),groups,summary['numberedFiles'],summary['updatedLinkDestinations'],audit/'before.zip')).encode()
        with (root/'文件名整理说明.md').open('xb') as f:f.write(doc)
        # Verify every ledger file, including all unchanged source originals/assets.
        done={}
        for n in state['notes'].values():
            for f in n['files']:done[f['path']]=f
        for rel,f in done.items():
            p=root/rel
            assert p.stat().st_size==f['size'] and fingerprint(p)==f['sha256'],'post-write verification failed: '+rel
        for rel,h in preserved.items():assert done[rel]['sha256']==h,'source hash changed: '+rel
        assert all(not (root/x['old']).exists() and (root/x['new']).is_file() for x in mapping)
        check=LinkRewriter(vault,root,mapping)
        for op in ops.values():
            p=op['dest']
            if p.suffix.lower() in ('.md','.html'):assert check.text(p.read_bytes().decode(),p)==p.read_bytes().decode(),'stale link: '+str(p)
        for _,target in rewriter.refs:assert (root/target).is_file(),'broken rewritten link: '+target
        assert sum(1 for _ in (root/'笔记').rglob('*.md'))==len(state['notes'])
        with zipfile.ZipFile(str(audit/'before.zip')) as z:assert z.testzip() is None
        (audit/'summary.json').write_bytes(dump(summary))
        print(json.dumps({'phase':'verified',**summary},ensure_ascii=False),flush=True)
    finally:lock.unlink()

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',required=True);parser.add_argument('--vault',required=True);parser.add_argument('--project',required=True);parser.add_argument('--audit',required=True);parser.add_argument('--apply',action='store_true')
    run(parser.parse_args())
