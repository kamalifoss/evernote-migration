import dns from 'node:dns/promises';
import net from 'node:net';
export function isPublicAddress(address){
 if(net.isIPv4(address)){const [a,b]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||(a===198&&(b===18||b===19)));}
 if(net.isIPv6(address)){const s=address.toLowerCase();if(s.startsWith('::ffff:'))return false;return s!=='::'&&s!=='::1'&&!/^(?:fc|fd|fe8|fe9|fea|feb|ff)/.test(s);}
 return false;
}
export function sniffImageMime(body){if(body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';if(body[0]===255&&body[1]===216&&body[2]===255)return 'image/jpeg';if(/^GIF8[79]a/.test(body.subarray(0,6).toString('ascii')))return 'image/gif';if(body.subarray(0,4).toString()==='RIFF'&&body.subarray(8,12).toString()==='WEBP')return 'image/webp';if(/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(body.subarray(0,1000).toString('utf8')))return 'image/svg+xml';if(body.subarray(0,2).toString()==='BM')return 'image/bmp';return null;}
export async function downloadRemote(url,{maxBytes=100*1024**2}={}){
 let target=new URL(url);
 for(let hop=0;hop<5;hop++){
  if(!['http:','https:'].includes(target.protocol)||target.username||target.password)throw new Error('外链图片地址不受支持');
  const answers=await dns.lookup(target.hostname,{all:true});
  if(!answers.length||answers.some(x=>!isPublicAddress(x.address)))throw new Error('外链图片指向本机或私有网络，已保留原链接');
  const response=await fetch(target,{redirect:'manual',signal:AbortSignal.timeout(30000),headers:{'User-Agent':'YinxiangPersonalArchive/1.0','Accept':'image/*'}});
  if([301,302,303,307,308].includes(response.status)){await response.body?.cancel();const location=response.headers.get('location');if(!location)throw new Error('图片跳转地址缺失');target=new URL(location,target);continue;}
  if(!response.ok){await response.body?.cancel();throw new Error(`外链图片返回 HTTP ${response.status}`);}
  const mime=response.headers.get('content-type')?.split(';')[0].trim()||'';
  if(!mime.startsWith('image/')&&!['application/octet-stream','binary/octet-stream',''].includes(mime)){await response.body?.cancel();throw new Error(`外链返回的不是图片：${mime}`);}
  if(Number(response.headers.get('content-length'))>maxBytes){await response.body?.cancel();throw new Error('外链图片过大');}
  const parts=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>maxBytes)throw new Error('外链图片超出大小限制');parts.push(chunk);}
  const body=Buffer.concat(parts);const detected=sniffImageMime(body);if(!mime.startsWith('image/')&&!detected)throw new Error('外链字节不是可识别的图片');return {body,mime:detected||mime,finalUrl:target.toString()};
 }
 throw new Error('外链图片重定向次数过多');
}
