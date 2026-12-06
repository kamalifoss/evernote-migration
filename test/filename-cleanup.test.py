import contextlib, importlib.util, io, json, pathlib, tempfile, types, unittest, urllib.parse, zipfile
SCRIPT=pathlib.Path(__file__).with_name('clean-yinxiang-filenames.py')
if not SCRIPT.exists(): SCRIPT=pathlib.Path(__file__).parents[1]/'scripts/clean-archive-filenames.py'
spec=importlib.util.spec_from_file_location('clean_archive',SCRIPT);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class FilenameCleanupTests(unittest.TestCase):
    def test_link_destinations_only(self):
        v=pathlib.Path('/fixture');r=v/'archive';guid='01234567-89ab-cdef-0123-456789abcdef';old='笔记/本/例子(a)--'+guid+'.md';new='笔记/本/例子(a).md';rw=m.LinkRewriter(v,r,[dict(old=old,new=new)])
        url=urllib.parse.quote(pathlib.Path(old).name,safe="!()*'")
        s='[例子](<'+url+'>)\n[[例子(a)--'+guid+']]\n[[archive/'+old[:-3]+'#段落|别名]]\n<a href="'+url+'">HTML</a>\nsource_note_id: "'+guid+'"\n[ref]: <'+url+'>\n[网上原件](https://example.com/'+url+')'
        x=rw.text(s,r/old)
        self.assertNotIn('--'+guid+'.md',x.split('https://')[0]);self.assertIn('source_note_id: "'+guid+'"',x)
        self.assertIn('[[例子(a)]]',x);self.assertIn('[[archive/笔记/本/例子(a)#段落|别名]]',x)
        self.assertIn('https://example.com/'+url,x);self.assertEqual(5,len(rw.refs))

    def test_duplicate_names_backup_manual_edit_and_idempotence(self):
        with tempfile.TemporaryDirectory() as tmp:
            v=pathlib.Path(tmp);r=v/'archive';project=v/'project';project.mkdir();(r/'笔记/本').mkdir(parents=True);(r/'迁移记录').mkdir();(r/'原始数据').mkdir()
            state={'notes':{},'assets':{},'remoteAssets':{}};inventory={'notes':{}};raws={}
            for i,title in enumerate(['标题','标题','标题（2）']):
                guid='01234567-89ab-cdef-0123-%012d'%i;key='personal:'+guid;rel='笔记/本/'+title+'--'+guid+'.md'
                content=('---\nsource_note_id: "'+guid+'"\n---\n# '+title+'\n原正文\n').encode()
                p=r/rel;p.write_bytes(content);raw='原始数据/'+guid+'.enml';data=b'<en-note>original</en-note>';(r/raw).write_bytes(data);raws[raw]=data
                state['notes'][key]={'guid':guid,'mdPath':rel,'status':'complete','files':[{'path':rel,'sha256':m.sha(content),'size':len(content)},{'path':raw,'sha256':m.sha(data),'size':len(data)}]}
                inventory['notes'][key]={'created':i}
            first=next(iter(state['notes'].values()));p=r/first['mdPath'];p.write_bytes(p.read_bytes()+b'user edit preserved\n')
            external=v/'backlink.md';external.write_text('[[archive/'+first['mdPath'][:-3]+'|别名]]')
            (r/'迁移记录/state.json').write_bytes(m.dump(state));(r/'迁移记录/inventory.json').write_bytes(m.dump(inventory));(r/'迁移记录/report.json').write_text('{}');(r/'迁移记录/最终验收.json').write_text('{"validation":{}}');(r/'迁移完成说明.md').write_text('# 完成\n')
            a=types.SimpleNamespace(root=str(r),vault=str(v),project=str(project),audit=str(project/'audit'),apply=False)
            with contextlib.redirect_stdout(io.StringIO()):m.run(a)
            self.assertTrue(p.exists());self.assertFalse((project/'audit/before.zip').exists())
            a.apply=True
            with contextlib.redirect_stdout(io.StringIO()):m.run(a)
            self.assertEqual({'标题.md','标题（2）.md','标题（3）.md'}, {x.name for x in (r/'笔记/本').glob('*.md')})
            self.assertIn('user edit preserved',(r/'笔记/本/标题.md').read_text());self.assertEqual('[[archive/笔记/本/标题|别名]]',external.read_text())
            for name,data in raws.items():self.assertEqual(data,(r/name).read_bytes())
            report=json.loads((r/'迁移记录/文件名整理报告.json').read_text());self.assertEqual(1,len(report['manualReadingFilesPreserved']))
            with zipfile.ZipFile(project/'audit/before.zip') as z:self.assertEqual(p.read_bytes() if p.exists() else (b'---\nsource_note_id: "01234567-89ab-cdef-0123-000000000000"\n---\n# '+ '标题'.encode()+b'\n'+ '原正文'.encode()+b'\nuser edit preserved\n'),z.read(str(p.relative_to(v))))
            with contextlib.redirect_stdout(io.StringIO()) as output:m.run(a)
            self.assertIn('already_clean',output.getvalue());self.assertFalse((r/'.migration.lock').exists())

    def test_lock_blocks_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            v=pathlib.Path(tmp);r=v/'archive';(r/'迁移记录').mkdir(parents=True)
            (r/'迁移记录/state.json').write_text('{"notes":{}}');(r/'迁移记录/inventory.json').write_text('{}');(r/'.migration.lock').write_text('{}')
            a=types.SimpleNamespace(root=str(r),vault=str(v),project=str(v/'project'),audit=str(v/'audit'),apply=True)
            with self.assertRaisesRegex(AssertionError,'locked'):m.run(a)
            self.assertTrue((r/'.migration.lock').exists())
if __name__=='__main__':unittest.main()
