"""Read only note tables and cached note files; never open account credentials."""
import argparse
import collections
import datetime
import hashlib
import json
import mimetypes
from pathlib import Path
import plistlib
import re
import sqlite3
import subprocess
import xml.etree.ElementTree as ET

UUID = re.compile(r'^[0-9a-fA-F-]{36}$')
DERIVED = {'.en-reco', '.en-appdat', '.en-altdat', '.en-altmetadat', '.en-pdf-text', '.en-rstxt'}

def digest(value):
    return {'type': 'Buffer', 'data': list(bytes.fromhex(value))}

def date(value):
    return round((value + 978307200) * 1000) if value is not None else None

def load_json(p):
    return json.loads(p.read_text())

def save_json(p, value):
    p.parent.mkdir(parents=True, exist_ok=True)
    temporary = p.with_suffix(p.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2))
    temporary.replace(p)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--inventory', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--existing-archive', type=Path)
    parser.add_argument('--export-script', type=Path)
    parser.add_argument('--hydrate-active-appdata', action='store_true')
    parser.add_argument('--cache-root', type=Path, required=True)
    parser.add_argument('--account-key', required=True, help='Account key from the matching API inventory')
    parser.add_argument('--account-id', required=True, help='Numeric account directory name')
    parser.add_argument('--shard', help='Shard ID for optional native export, e.g. s1')
    args = parser.parse_args()
    args.output = args.output.resolve()
    if args.export_script: args.export_script = args.export_script.resolve()
    inventory = load_json(args.inventory)
    if args.hydrate_active_appdata and (not args.export_script or not re.fullmatch(r's\d+', args.shard or '')):
        parser.error('--hydrate-active-appdata requires --export-script and --shard')
    if (inventory['accountKey'] != args.account_key or not args.account_id.isdecimal()
            or args.cache_root.resolve().name != args.account_id):
        raise ValueError('账户不匹配')
    cache = args.cache_root.resolve()
    c = sqlite3.connect((cache / 'localNoteStore/LocalNoteStore.sqlite').as_uri() + '?mode=ro', uri=True)
    c.row_factory = sqlite3.Row
    c.execute('BEGIN')
    # Deliberately exclude preferences, share keys, user membership, auth and messaging tables.
    notes = {r['Z_PK']: dict(r) for r in c.execute('SELECT Z_PK,ZGUID,ZLOCALUUID,ZACTIVE,ZSPACENOTE,ZNOTEBOOK,ZTITLE,ZDATALENGTH,hex(ZDATAHASH) AS DATAHASH,ZUPDATESEQUENCENUMBER,ZDATECREATED,ZDATEUPDATED,ZDATEDELETED,ZAUTHOR,ZSOURCE,ZSOURCEAPPLICATION,ZSOURCEURL,ZCONTENTCLASS,ZLATITUDE,ZLONGITUDE,ZALTITUDE,ZSUBJECTDATE,ZREMINDERORDER,ZREMINDERTIME,ZREMINDERDONETIME FROM ZENNOTE')}
    resources = collections.defaultdict(list)
    for r in c.execute('SELECT ZNOTE,ZGUID,ZLOCALUUID,ZMIME,ZDATALENGTH,hex(ZDATAHASH) AS DATAHASH,hex(ZRECOHASH) AS RECOHASH,ZWIDTH,ZHEIGHT,ZDURATION,ZACTIVE,ZFILENAME,ZSOURCEURL,ZTIMESTAMP,ZATTACHMENT,ZUPDATESEQUENCENUMBER FROM ZENRESOURCE'):
        resources[r['ZNOTE']].append(dict(r))
    note_tags = collections.defaultdict(list)
    for r in c.execute('SELECT j.Z_10NOTES,t.ZGUID FROM Z_10TAGS j JOIN ZENTAG t ON t.Z_PK=j.Z_23TAGS'):
        note_tags[r[0]].append(r[1])
    books = {r['Z_PK']: dict(r) for r in c.execute('SELECT Z_PK,ZGUID,ZNAME,ZSTACK,ZLOCALNOTEBOOK FROM ZENNOTEBOOK')}
    space_notes = {r['Z_PK']: dict(r) for r in c.execute('SELECT Z_PK,ZNOTEBOOK,ZTEAMSPACE,ZSPACEID,ZNOTEBOOKID FROM ZENTEAMSPACENOTE')}
    space_books = {r['Z_PK']: dict(r) for r in c.execute('SELECT Z_PK,ZGUID,ZNAME FROM ZENTEAMSPACENOTEBOOK')}
    spaces = {r['Z_PK']: dict(r) for r in c.execute('SELECT Z_PK,ZGUID,ZNAME FROM ZENTEAMSPACE')}
    c.close()
    cloud = {n['guid']: (k, n) for k, n in inventory['notes'].items()}
    local_guids = {n['ZGUID'] for n in notes.values()}
    if set(cloud) - local_guids:
        raise ValueError('客户端缓存缺少云端笔记，不能作为完整替代源')
    previous = {}
    if args.existing_archive and (args.existing_archive / '迁移记录/state.json').exists():
        previous = load_json(args.existing_archive / '迁移记录/state.json')['notes']
    result = {'schemaVersion': 1, 'accountKey': inventory['accountKey'], 'cacheRoot': str(cache), 'generatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'notes': {}, 'resources': {}, 'extraKeys': [], 'validation': {}, 'appdataErrors': []}
    stats = collections.Counter()
    for pk, n in notes.items():
        guid, local = n['ZGUID'], n['ZLOCALUUID']
        if not UUID.fullmatch(guid) or not UUID.fullmatch(local):
            raise ValueError('缓存标识异常')
        folder = cache / 'content' / local
        body_file = folder / 'content.enml'
        body = body_file.read_bytes()
        if hashlib.md5(body).hexdigest() != n['DATAHASH'].lower():
            raise ValueError('缓存正文哈希异常：' + guid)
        if guid in cloud:
            key, meta = cloud[guid]
            if bytes(meta['contentHash']['data']).hex() != n['DATAHASH'].lower() or meta['updateSequenceNum'] != n['ZUPDATESEQUENCENUMBER']:
                raise ValueError('缓存与云端版本不同：' + guid)
            stats['cloudNotesMatched'] += 1
        else:
            key = ('native-space:' if n['ZSPACENOTE'] else 'native-local:') + guid
            book = books.get(n['ZNOTEBOOK'], {})
            source_book = {'guid': book.get('ZGUID', 'native-unknown'), 'name': book.get('ZNAME', '客户端补充'), 'stack': book.get('ZSTACK') or '客户端补充'}
            if n['ZSPACENOTE']:
                sn = space_notes[n['ZSPACENOTE']]
                sb = space_books.get(sn['ZNOTEBOOK'], {})
                space = spaces.get(sn['ZTEAMSPACE']) or next((x for x in spaces.values() if x['ZGUID']==sn['ZSPACEID']), {})
                sb = sb or next((x for x in space_books.values() if x['ZGUID']==sn['ZNOTEBOOKID']), {})
                source_book = {'guid': sb.get('ZGUID', 'space-root-'+str(space.get('ZGUID') or sn['ZSPACEID'])), 'name': sb.get('ZNAME', '空间根目录'), 'stack': '空间：' + space.get('ZNAME', '未命名空间'), 'nativeSpaceGuid': space.get('ZGUID')}
            if not any(b['guid'] == source_book['guid'] for b in inventory['notebooks']):
                inventory['notebooks'].append(source_book)
            attrs = {a: n[b] for a, b in {'author':'ZAUTHOR','source':'ZSOURCE','sourceURL':'ZSOURCEURL','sourceApplication':'ZSOURCEAPPLICATION','contentClass':'ZCONTENTCLASS','latitude':'ZLATITUDE','longitude':'ZLONGITUDE','altitude':'ZALTITUDE','reminderOrder':'ZREMINDERORDER'}.items() if n[b] is not None}
            for a,b in {'subjectDate':'ZSUBJECTDATE','reminderTime':'ZREMINDERTIME','reminderDoneTime':'ZREMINDERDONETIME'}.items():
                if n[b] is not None: attrs[a] = date(n[b])
            meta = {'guid': guid, 'title': n['ZTITLE'], 'scope': key.split(':')[0], 'notebookGuid': source_book['guid'], 'tagGuids': note_tags[pk], 'contentHash': digest(n['DATAHASH']), 'contentLength': n['ZDATALENGTH'], 'created': date(n['ZDATECREATED']), 'updated': date(n['ZDATEUPDATED']), 'deleted': date(n['ZDATEDELETED']), 'active': bool(n['ZACTIVE']), 'updateSequenceNum': n['ZUPDATESEQUENCENUMBER'], 'attributes': attrs, 'resources': []}
            inventory['notes'][key] = meta
            result['extraKeys'].append(key)
        item = {'key': key, 'bodyFile': str(body_file), 'contentHash': n['DATAHASH'].lower(), 'usn': n['ZUPDATESEQUENCENUMBER'], 'resources': [], 'orphanMedia': {}}
        listed = {r['guid']: r for r in meta.get('resources') or []}
        for r in resources[pk]:
            rid = r['ZLOCALUUID']
            if not UUID.fullmatch(rid): raise ValueError('附件缓存标识异常')
            candidates = [f for f in folder.glob(rid + '*') if f.is_file() and f.stem == rid and f.suffix not in DERIVED]
            valid = [f for f in candidates if f.stat().st_size == r['ZDATALENGTH'] and hashlib.md5(f.read_bytes()).hexdigest() == r['DATAHASH'].lower()]
            if not valid: raise ValueError('原始附件缓存缺失或哈希异常：' + r['ZGUID'])
            resource = listed.get(r['ZGUID'])
            if resource:
                if bytes(resource['data']['bodyHash']['data']).hex() != r['DATAHASH'].lower() or resource['data']['size'] != r['ZDATALENGTH']:
                    raise ValueError('附件与云端不同：' + r['ZGUID'])
            else:
                resource = {'guid': r['ZGUID'], 'noteGuid': guid, 'mime': r['ZMIME'], 'data': {'size': r['ZDATALENGTH'], 'bodyHash': digest(r['DATAHASH'])}, 'width': r['ZWIDTH'], 'height': r['ZHEIGHT'], 'duration': r['ZDURATION'], 'active': bool(r['ZACTIVE']), 'updateSequenceNum': r['ZUPDATESEQUENCENUMBER'], 'attributes': {'fileName': r['ZFILENAME'], 'sourceURL': r['ZSOURCEURL'], 'attachment': bool(r['ZATTACHMENT'])}}
                meta['resources'].append(resource)
            descriptor = {'data': str(valid[0]), 'metadata': resource, 'noteGuid': guid}
            for kind, extension in (('recognition', '.en-reco'), ('alternateData', '.en-altdat')):
                f = folder / (rid + extension)
                if f.exists():
                    descriptor[kind] = str(f)
                    if not resource.get(kind):
                        b = f.read_bytes(); resource[kind] = {'size': len(b), 'bodyHash': digest(hashlib.md5(b).hexdigest())}
            app_file = folder / (rid + '.en-appdat')
            if app_file.exists():
                app = plistlib.loads(app_file.read_bytes())
                if not isinstance(app, dict) or not all(isinstance(k,str) and isinstance(v,str) for k,v in app.items()):
                    raise ValueError('附件附加数据格式异常')
                descriptor['applicationData'] = {'fullMap': app, 'keysOnly': None}
            result['resources'][r['ZGUID']] = descriptor
            item['resources'].append(r['ZGUID'])
            stats['originalResourcesVerified'] += 1
        # Some ENML media references were omitted from both getNote and the local resource table.
        missing = set(re.findall(r'<en-media\b[^>]*\bhash=[\"\x27]([0-9a-fA-F]{32})', body.decode('utf8'))) - {bytes(r['data']['bodyHash']['data']).hex() for r in meta.get('resources') or []}
        for f in folder.iterdir():
            if not missing: break
            if not f.is_file() or not UUID.fullmatch(f.stem) or f.suffix in DERIVED: continue
            b = f.read_bytes(); h = hashlib.md5(b).hexdigest()
            if h in missing:
                mime = mimetypes.guess_type(f.name)[0]
                if not mime:
                    mime = 'image/png' if b.startswith(b'\x89PNG') else 'image/jpeg' if b.startswith(b'\xff\xd8\xff') else 'image/gif' if b.startswith(b'GIF8') else 'application/pdf' if b.startswith(b'%PDF') else 'application/octet-stream'
                item['orphanMedia'][h] = {'file': str(f), 'mime': mime, 'size': len(b)}
                missing.remove(h)
                stats['orphanMediaVerified'] += 1
        if missing: item['unavailableMediaHashes'] = sorted(missing)
        app_meta = (meta.get('attributes') or {}).get('applicationData')
        needed = app_meta.get('keysOnly') or [] if app_meta else []
        if needed:
            old = previous.get(key)
            if old and old.get('status') == 'complete' and args.existing_archive:
                prior = load_json(args.existing_archive / (old['rawBase'] + '.json'))
                app = (prior.get('attributes') or {}).get('applicationData') or {}
                if set(needed).issubset(app.get('fullMap') or {}): item['applicationData'] = app
            enex = args.output.parent / 'native-appdata-enex' / (guid + '.enex')
            if args.hydrate_active_appdata and meta['active'] and not item.get('applicationData'):
                enex.parent.mkdir(parents=True, exist_ok=True)
                try:
                    if not enex.exists():
                        link = f'evernote:///view/{args.account_id}/{args.shard}/{guid}/{guid}/'
                        subprocess.run(['/usr/bin/osascript',str(args.export_script),args.account_id,link,str(enex)],capture_output=True,text=True,check=True,timeout=190)
                    document = ET.parse(enex).getroot()
                    if len(document.findall('note')) != 1: raise ValueError('ENEX笔记数量异常')
                    app = {e.attrib['key']: e.text or '' for e in document.findall('note/note-attributes/application-data') if 'key' in e.attrib}
                    if not set(needed).issubset(app): raise ValueError('ENEX附加数据键不完整')
                    item['applicationData'] = {'fullMap': app, 'keysOnly': None}
                    stats['noteAppdataFromNativeExport'] += 1
                except Exception as e:
                    result['appdataErrors'].append({'guid': guid, 'type': type(e).__name__})
            if not item.get('applicationData'): stats['noteAppdataRequiresAPI'] += 1
        result['notes'][guid] = item
        stats['notesVerified'] += 1
        if stats['notesVerified'] % 250 == 0: print(json.dumps({'event':'cache_index_progress','notes':stats['notesVerified']}), flush=True)
    inventory['nativeSpaces'] = list(spaces.values())
    inventory['nativeSpaceNotebooks'] = list(space_books.values())
    inventory['nativeSupplement'] = {'source': 'signed-in-desktop-cache', 'scannedAt': result['generatedAt'], 'count': len(result['extraKeys']), 'keys': result['extraKeys'], 'cloudNotesMatched': stats['cloudNotesMatched']}
    inventory['resourceCount'] = sum(len(n.get('resources') or []) for n in inventory['notes'].values())
    result['inventoryFile'] = str(args.output.with_name('native-inventory.json'))
    result['validation'] = dict(stats)
    save_json(Path(result['inventoryFile']), inventory)
    save_json(args.output, result)
    print(json.dumps({'event':'cache_index_complete', **dict(stats), 'extraNotes':len(result['extraKeys']), 'appdataErrors':len(result['appdataErrors'])}), flush=True)

if __name__ == '__main__':
    main()
