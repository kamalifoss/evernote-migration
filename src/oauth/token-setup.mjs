import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import Evernote from 'evernote';

const root = path.resolve(process.argv[2] || fileURLToPath(new URL('../../', import.meta.url)));
const envPath = path.join(root, '.env');
const csrf = randomBytes(24).toString('hex');
const original = await fs.readFile(envPath, 'utf8');
const originalToken = original.match(/^YINXIANG_(?:ACCESS|DEVELOPER)_TOKEN=(S=[^\r\n]+)/m)?.[1] || '';
const expectedUser = originalToken.match(/(?:^|:)U=([^:]+)/)?.[1];
let busy = false;
let saved = false;
let localOrigin;
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>印象笔记迁移 · 恢复连接</title><style>body{font:17px/1.8 -apple-system,sans-serif;background:#f6f7f5;color:#25352b;margin:0}main{max-width:680px;margin:8vh auto;padding:35px;background:white;border-radius:18px}h1{font-size:28px}input{box-sizing:border-box;width:100%;padding:14px;border:1px solid #b8c7bd;border-radius:8px;font-size:16px}button{background:#296a45;color:white;border:0;border-radius:8px;padding:13px 24px;font-size:16px;margin-top:20px}p{margin:18px 0}a{color:#296a45}#status{white-space:pre-wrap}</style><main><h1>恢复印象笔记迁移连接</h1><p>在<a href="https://app.yinxiang.com/api/DeveloperToken.action" target="_blank" rel="noreferrer noopener">印象笔记官方页面</a>登录你的原账户，生成新的 Developer Token，再粘贴到这里。</p><p>此页面仅在本机接收凭证。凭证将直接用于印象笔记连接验证，通过后保存到原迁移工具配置，不会显示在聊天中。</p><form><label for="token">Developer Token</label><input id="token" type="password" autocomplete="off" spellcheck="false" required placeholder="S=s…:U=…"><button>验证并保存</button></form><p id="status" role="status"></p></main><script>document.querySelector('form').onsubmit=async(e)=>{e.preventDefault();const b=document.querySelector('button'),s=document.querySelector('#status'),t=document.querySelector('#token');b.disabled=true;s.textContent='正在验证连接…';try{const r=await fetch('/save',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'${csrf}'},body:JSON.stringify({token:t.value.trim()})});const d=await r.json();s.textContent=d.message;if(d.ok){t.value='';document.querySelector('form').hidden=true;}}catch{ s.textContent='连接未完成，请回到聊天说明情况。';}finally{b.disabled=false;}};</script></html>`;
function send(res, status, data) {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));}
const server = http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
 if(req.headers.host!==new URL(localOrigin).host){send(res,403,{ok:false,message:'来源校验失败。'});return;}
 if(req.method==='GET'&&req.url===`/${csrf}`){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);return;}
 if(req.method!=='POST'||req.url!=='/save'){send(res,404,{ok:false,message:'页面不存在。'});return;}
 if(req.headers.origin!==localOrigin||req.headers['x-csrf-token']!==csrf){send(res,403,{ok:false,message:'来源校验失败。'});return;}
 if(busy||saved){send(res,409,{ok:false,message:saved?'凭证已经保存。':'正在验证，请稍候。'});return;}
 busy=true;
 try {
  let body='';for await(const chunk of req){body+=chunk;if(body.length>8192)throw new Error('输入过长。');}
  const token=String(JSON.parse(body).token||'').trim();
  const shard=token.match(/^S=(s\d+):/)?.[1];
  const user=token.match(/(?:^|:)U=([^:]+)/)?.[1];
  if(!shard||!user||/[\r\n]/.test(token))throw new Error('Token 格式不正确，请复制完整的 Developer Token。');
  if(expectedUser&&user!==expectedUser)throw new Error('这不是原迁移工具连接的账户。请登录原印象笔记账户后重新生成。');
  const client=new Evernote.Client({token,sandbox:false,china:true,serviceHost:'app.yinxiang.com'});
  const storeUrl=`https://app.yinxiang.com/shard/${shard}/notestore`;
  const store=client.getNoteStore(storeUrl);
  let timer;
  try{await Promise.race([store.listNotebooks(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('验证超时，请稍后重试。')),25000);})]);}finally{clearTimeout(timer);}
  const updates={YINXIANG_SOURCE:'api',YINXIANG_ENV:'production',YINXIANG_AUTH_MODE:'developer_token',YINXIANG_DEVELOPER_TOKEN:token,YINXIANG_ACCESS_TOKEN:'',YINXIANG_NOTE_STORE_URL:storeUrl};
  let text=await fs.readFile(envPath,'utf8');
  for(const [key,value] of Object.entries(updates)){
   const re=new RegExp(`^${key}=.*$`,'m');
   text=re.test(text)?text.replace(re,()=>`${key}=${value}`):`${text.trimEnd()}\n${key}=${value}\n`;
  }
  const temp=`${envPath}.tmp-${randomBytes(6).toString('hex')}`;
  await fs.writeFile(temp,text,{mode:0o600,flag:'wx'});await fs.rename(temp,envPath);
  saved=true;
  console.log(JSON.stringify({event:'credential_saved',ok:true,accountMatched:true}));
  send(res,200,{ok:true,message:'连接验证成功，凭证已保存。可以关闭本页，返回聊天；接下来将盘点账户内容。'});
  setTimeout(()=>server.close(),1000);
 }catch(e){
  const labels={3:'Token 无完整读取权限，请检查开发者凭证。',8:'Token 无效，请重新生成。',9:'Token 已过期，请重新生成。',19:'请求限流，请稍后重试。'};
  send(res,400,{ok:false,message:labels[e.errorCode]||(e.message&&!/S=s|token=/i.test(e.message)?e.message:'连接验证失败，请重新检查凭证或回到聊天说明情况。')});
  console.log(JSON.stringify({event:'credential_validation_failed',code:e.errorCode??null}));
 }finally{busy=false;}
});
server.requestTimeout=30000;
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
localOrigin=`http://127.0.0.1:${server.address().port}`;
const localUrl=`${localOrigin}/${csrf}`;
console.log(JSON.stringify({event:'token_setup_ready',url:localUrl,expiresInMinutes:30}));
execFile('/usr/bin/open',['https://app.yinxiang.com/api/DeveloperToken.action']);
execFile('/usr/bin/open',[localUrl]);
const expiry=setTimeout(()=>{console.log(JSON.stringify({event:'token_setup_expired'}));server.close();},30*60*1000);
server.on('close',()=>clearTimeout(expiry));
