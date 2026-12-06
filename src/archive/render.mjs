import path from 'node:path';
import TurndownService from 'turndown';
import {gfm} from 'turndown-plugin-gfm';
import domino from '@mixmark-io/domino';
import {bytes,safeName} from './storage.mjs';
const q=JSON.stringify;
export function relativeUrl(fromFile,toFile){return path.relative(path.dirname(fromFile),toFile).split(path.sep).map(encodeURIComponent).join('/');}
export function hashHex(value){return bytes(value).toString('hex');}
export function findGuid(href){const matches=String(href).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi);return matches?.at(-1)?.toLowerCase()||null;}
function escapeHtml(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
export function notePath(note,inventory){
 const book=inventory.notebooks.find(n=>n.guid===note.notebookGuid);
 const linked=inventory.linked.find(n=>n.guid===note.scope);
 const parts=['笔记'];
 if(note.active===false)parts.push('废纸篓');
 if(linked)parts.push('共享笔记');
 if(book?.stack||linked?.stack)parts.push(safeName(book?.stack||linked?.stack));
 parts.push(`${safeName(book?.name||linked?.shareName||note.notebookGuid||'未知笔记本',55)}--${safeName(note.notebookGuid||note.scope,40)}`);
 parts.push(`${safeName(note.title,60)}--${safeName(note.guid,40)}.md`);
 return path.join(...parts);
}
export function extractMindMap(content){const d=domino.createDocument(String(content||'').replace(/<\?xml[^>]*\?>/gi,'').replace(/<!DOCTYPE[^>]*>/gi,''));for(const el of Array.from(d.querySelectorAll('center'))){try{const data=JSON.parse(el.textContent.trim());if(data&&typeof data==='object'&&('name' in data||'children' in data))return data;}catch{}}return null;}
export function inlineImages(content){return [...new Set(Array.from(domino.createDocument(content||'').querySelectorAll('img[src]')).map(x=>x.getAttribute('src')).filter(x=>/^data:image\//i.test(x)))];}
export function renderNote(note,{inventory,mdPath,rawHtmlPath,assets=new Map(),notePaths=new Map(),remoteAssets=new Map()}){
 const warnings=[];
 const unsupported=[];
 const prep=String(note.content||'').replace(/<\?xml[^>]*\?>/gi,'').replace(/<!DOCTYPE[^>]*>/gi,'').replace(/<(en-media|en-todo)\b([^>]*?)\/?>/gi,'<$1$2></$1>');
 const doc=domino.createDocument(prep);
 for(const node of Array.from(doc.querySelectorAll('script,iframe,object,embed,link,meta,base,style')))node.remove();
 for(const node of Array.from(doc.querySelectorAll('*'))){
  for(const attribute of [...node.attributes])if(/^on/i.test(attribute.name)||['srcdoc','action','formaction'].includes(attribute.name))node.removeAttribute(attribute.name);
  for(const name of ['href','src','xlink:href'])if(/^\s*(?:javascript|vbscript):/i.test(node.getAttribute(name)||''))node.removeAttribute(name);
 }
 for(const media of Array.from(doc.querySelectorAll('en-media'))){
  const hash=(media.getAttribute('hash')||'').toLowerCase();const item=assets.get(hash);
  const replacement=doc.createElement(item?.mime?.startsWith('image/')?'img':'a');
  if(item){replacement.setAttribute(replacement.tagName==='IMG'?'src':'href',relativeUrl(mdPath,item.path));replacement.setAttribute('data-asset-path',item.path);replacement.setAttribute('alt',item.name||'图片');replacement.textContent=replacement.tagName==='IMG'?'':item.name||'附件';}
  else{replacement.textContent=`〔附件未找到：${hash||media.getAttribute('type')||'未知资源'}〕`;warnings.push(`missing_resource:${hash}`);}
  media.replaceWith(replacement);
 }
 if(note.attributes?.contentClass==='yinxiang.mindMapping'){const data=extractMindMap(note.content);if(data){const make=(item)=>{const li=doc.createElement('li');li.textContent=String(item.name||item.text||'');if(item.children?.length){const ul=doc.createElement('ul');for(const child of item.children)ul.appendChild(make(child));li.appendChild(ul);}return li;};const list=doc.createElement('ul');list.appendChild(make(data));const center=doc.querySelector('center');if(center)center.replaceWith(list);}else unsupported.push('mindmap_structure_unparsed');}
 for(const block of Array.from(doc.querySelectorAll('div[style]'))){if(/--en-codeblock\s*:\s*true/.test(block.getAttribute('style'))){const pre=doc.createElement('pre');const code=doc.createElement('code');const language=block.getAttribute('style').match(/--en-codeblockLanguage\s*:\s*([^;]+)/)?.[1];if(language)code.className=`language-${language}`;code.textContent=block.textContent;pre.appendChild(code);block.replaceWith(pre);}}
 for(const todo of Array.from(doc.querySelectorAll('en-todo')))todo.replaceWith(doc.createTextNode(todo.getAttribute('checked')==='true'?'☑ ':'□ '));
 for(const crypt of Array.from(doc.querySelectorAll('en-crypt'))){
  const pre=doc.createElement('pre');pre.textContent=`〔加密内容，密文原样保存于原始 ENML〕\n${crypt.textContent}`;crypt.replaceWith(pre);unsupported.push('encrypted');
 }
 for(const node of Array.from(doc.querySelectorAll('a[href]'))){
  const href=node.getAttribute('href');
  if(/^(?:evernote:|https?:\/\/(?:app\.)?yinxiang\.com\/(?:shard|l)\/)/i.test(href)){
   const guid=findGuid(href);const target=guid&&notePaths.get(guid);
   if(target){node.setAttribute('href',relativeUrl(mdPath,target));node.setAttribute('data-note-path',target);}
   else warnings.push(`unresolved_note_link:${href}`);
  }
 }
 for(const img of Array.from(doc.querySelectorAll('img[src]'))){
  const url=(img.getAttribute('src')||'').trim();if(img.hasAttribute('data-asset-path'))continue;
  if(/^data:image\//i.test(url)&&remoteAssets.has(url)){const local=remoteAssets.get(url);img.setAttribute('src',relativeUrl(mdPath,local.path));img.setAttribute('data-asset-path',local.path);}
  else if(/^https?:\/\//i.test(url)){
   const local=remoteAssets.get(url);
   if(local){img.setAttribute('src',relativeUrl(mdPath,local.path));img.setAttribute('data-asset-path',local.path);}
   else{warnings.push(`external_image:${url}`);const a=doc.createElement('a');a.href=url;a.textContent=`〔外链图片尚未本地化：${img.getAttribute('alt')||'图片'}〕`;img.replaceWith(a);}
  }else if(!/^data:image\//i.test(url))warnings.push(`unrecognized_image:${url}`);
 }
 const supported=new Set(['yinxiang.markdown','Yinxiang.MiniAppQuickNote','yinxiang.mindMapping','yinxiang.superNote','yinxiang.peso.rte','evernote.contact.1','yinxiang.peso.superNote','yinxiang.evermind']);
 if(note.attributes?.contentClass&&!supported.has(note.attributes.contentClass))unsupported.push(`contentClass:${note.attributes.contentClass}`);
 if(!doc.body.textContent.trim()&&!(note.resources||[]).length&&!doc.querySelector('img')&&note.contentLength>100)warnings.push('empty_rendered_body');
 const converter=new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-',emDelimiter:'*'});
 converter.use(gfm);
 converter.addRule('archive-table',{filter:'table',replacement:(_content,node)=>`\n\n${node.outerHTML}\n\n`});
 converter.addRule('archive-checkbox',{filter:node=>node.nodeName==='INPUT'&&node.getAttribute('type')==='checkbox',replacement:(_c,node)=>node.hasAttribute('checked')?'☑ ':'□ '});
 const body=converter.turndown(doc.body);
 const book=inventory.notebooks.find(n=>n.guid===note.notebookGuid);
 const tagMap=new Map(inventory.tags.map(t=>[t.guid,t.name]));
 const tags=(note.tagGuids||[]).map(id=>tagMap.get(id)||id);
 const front=['---','source: yinxiang','migration_status: pending_organization',`source_note_id: ${q(note.guid)}`,`source_scope: ${q(note.scope)}`,`source_notebook: ${q(book?.name||note.notebookGuid||'')}`,`source_stack: ${q(book?.stack||'')}`,`source_tags: ${q(tags)}`,`created: ${q(note.created?new Date(note.created).toISOString():'')}`,`updated: ${q(note.updated?new Date(note.updated).toISOString():'')}`,`source_deleted: ${note.active===false}`,`source_url: ${q(note.attributes?.sourceURL||'')}`,'---',''];
 const resources=[...new Map([...assets.values()].map(x=>[x.path,x])).values()];
 const appendix=resources.length?'\n\n---\n\n附件原件：\n\n'+resources.map(x=>`- [${(x.name||'附件').replace(/[\[\]]/g,'')}](<${relativeUrl(mdPath,x.path)}>)`).join('\n'):'';
 const rawLink=`\n\n[查看保留排版的本地副本](<${relativeUrl(mdPath,rawHtmlPath)}>)`;
 const markdown=front.join('\n')+`# ${String(note.title||'未命名').replace(/\n/g,' ')}\n\n${body}${appendix}${rawLink}\n`;
 // The HTML lives in another directory; adjust every local image/link accordingly.
 for(const node of Array.from(doc.querySelectorAll('[data-asset-path],[data-note-path]'))){
  const target=node.getAttribute('data-asset-path')||node.getAttribute('data-note-path');
  node.setAttribute(node.tagName==='IMG'?'src':'href',relativeUrl(rawHtmlPath,target));node.removeAttribute('data-asset-path');node.removeAttribute('data-note-path');
 }
 const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file: data:; media-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(note.title)}</title><style>body{max-width:1000px;margin:40px auto;padding:0 24px;font:17px/1.7 -apple-system,sans-serif;color:#222}img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px}pre{white-space:pre-wrap}</style></head><body><h1>${escapeHtml(note.title)}</h1>${doc.body.innerHTML}</body></html>`;
 return {markdown,html,warnings:[...new Set(warnings)],unsupported:[...new Set(unsupported)]};
}
export function listMediaHashes(content){const d=domino.createDocument(String(content||'').replace(/<(en-media)\b([^>]*?)\/?>/gi,'<$1$2></$1>'));return [...new Set(Array.from(d.querySelectorAll('en-media[hash]')).map(n=>(n.getAttribute('hash')||'').toLowerCase()).filter(x=>/^[a-f0-9]{32}$/.test(x)))];}
export function listExternalImages(content){const doc=domino.createDocument(content||'');return [...new Set(Array.from(doc.querySelectorAll('img[src]')).map(x=>(x.getAttribute('src')||'').trim()).filter(x=>/^https?:\/\//i.test(x)))];}
