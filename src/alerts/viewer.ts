import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { lstatSync, readFileSync } from 'node:fs';
import { once } from 'node:events';

const png = Buffer.from('89504e470d0a1a0a', 'hex');

export function freshImage(file: string | undefined, now = Date.now()) {
  if (!file) return;
  try {
    const stat = lstatSync(file);
    const age = now - stat.mtimeMs;
    if (!stat.isFile() || age < -5000 || age > 180000 || stat.size > 2_000_000) return;
    const data = readFileSync(file);
    if (data.subarray(0, 8).equals(png) && data.length > 32) return data;
  } catch { /* 换码期间文件可能暂时不存在 */ }
}

function page(nonce: string) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>群消息采集 · 本机登录</title>
<style nonce="${nonce}">
body{font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#17312f;background:#eef5f3;display:grid;place-items:center;min-height:95vh}
main{background:white;text-align:center;padding:30px 42px;border-radius:18px;max-width:88vw}
h1{font-size:24px;margin:0}p{color:#526b68}img{width:min(300px,75vw);image-rendering:pixelated}small{display:block;color:#607673}
</style></head><body><main><h1 id="title">群消息采集需要重新登录</h1>
<p id="status">正在检查本机登录码…</p><img id="code" alt="本机登录码" hidden>
<small>每 3 秒检查一次 · 请勿转发二维码或页面地址</small></main>
<script nonce="${nonce}">
const code=document.getElementById('code'), info=document.getElementById('status');
let last;
function clearCode(){code.hidden=true;code.removeAttribute('src');if(last)URL.revokeObjectURL(last);last=null}
async function refresh(){
  try{
    const r=await fetch('image',{cache:'no-store',signal:AbortSignal.timeout(4500)});
    if(!r.ok){clearCode();info.textContent='旧码已失效，等待更新…'}
    else{
      const blob=await r.blob();clearCode();last=URL.createObjectURL(blob);
      code.src=last;code.hidden=false;info.textContent='请使用手机 QQ 扫一扫，确认账号后登录';
    }
    setTimeout(refresh,3000)
  }catch{
    clearCode();document.getElementById('title').textContent='本次扫码页面已关闭';
    info.textContent='请以采集恢复通知为准，可以关闭此标签页。';
  }
}
window.addEventListener('pagehide',clearCode);refresh();
</script></body></html>`;
}

// 每次事件使用独立的回环端口和随机地址。仅从指定文件读取，不缓存登录码。
export async function openViewer(file: string) {
  const root = '/' + randomBytes(24).toString('hex') + '/';
  const nonce = randomBytes(16).toString('hex');
  let host = '';
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', `default-src 'none'; connect-src 'self'; img-src blob:; frame-ancestors 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'`);
    if (req.method === 'GET' && req.headers.host === host) {
      if (req.url === root) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(nonce));
        return;
      }
      if (req.url === root + 'image') {
        const bytes = freshImage(file);
        if (bytes) {
          res.writeHead(200, { 'Content-Type': 'image/png' }).end(bytes);
          return;
        }
      }
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('无法启动本机页面');
  host = '127.0.0.1:' + address.port;
  return {
    url: 'http://' + host + root,
    close() { host = ''; server.close(); server.closeAllConnections(); }
  };
}
