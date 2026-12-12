import type { Config } from '../config/index.js';
import { renderDigest, type Digest } from '../digest/index.js';

export type Channel = keyof Config['sink'];
export type Request = (url: string, method: 'POST' | 'PATCH' | 'PUT' | 'GET', headers: Record<string,string>, body?: string) => Promise<Response>;
export interface Destination {
  target: string;
  send: (request: Request, id: string) => Promise<void>;
}
export class DeliveryError extends Error {}

function env(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new DeliveryError('缺少环境变量');
  return value;
}

function notionBlocks(digest: Digest) {
  const children = [];
  let text = renderDigest(digest);
  while (text.length && children.length < 100) {
    const part = text.slice(0, 1800).replace(/[\uD800-\uDBFF]$/, '');
    children.push({ object:'block', type:'paragraph', paragraph: {
      rich_text:[{ type:'text', text:{ content:part } }]
    } });
    text = text.slice(part.length);
  }
  const body = JSON.stringify({ children });
  if (text || Buffer.byteLength(body) > 450000) throw new DeliveryError('超过单次页面追加上限，未投递');
  return body;
}

export function destination(name: Channel, config: Config['sink'], digest: Digest): Destination {
  if (name === 'notion' && config.notion.enabled) {
    const page = config.notion.pageId.replaceAll('-', '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(page)) throw new DeliveryError('请检查 Notion 页面 ID');
    const token = env(config.notion.tokenEnv);
    const body = notionBlocks(digest);
    return { target:page, async send(request) {
      await request('https://api.notion.com/v1/blocks/' + page + '/children', 'PATCH',
        { Authorization:'Bearer ' + token, 'Notion-Version':'2026-12-01' }, body);
    } };
  }
  if (name === 'github' && config.github.enabled) {
    const { repository, path, tokenEnv } = config.github;
    const dir = path.replace(/\/+$/, '').split('/');
    if ([...dir, ...repository.split('/')].some(p => !p || p === '.' || p === '..' || p.includes('\\'))) {
      throw new DeliveryError('请检查 GitHub 仓库名及目录');
    }
    const repo = 'https://api.github.com/repos/' + repository;
    const headers = { Authorization:'Bearer ' + env(tokenEnv), Accept:'application/vnd.github+json' };
    const filename = 'digest-' + digest.window.start + '-' + digest.window.end + '.json';
    const file = dir.map(encodeURIComponent).join('/') + '/' + filename;
    return { target:repository.toLowerCase() + '/' + file, async send(request) {
      try {
        const info = await request(repo, 'GET', headers);
        const data = await info.json() as { private?: boolean };
        if (data.private !== true) throw new DeliveryError('仅允许写入已确认的私有仓库');
      } catch (error) {
        if (error instanceof DeliveryError) throw error;
        throw new DeliveryError('无法核对 GitHub 仓库可见性，未写入');
      }
      const content = Buffer.from(JSON.stringify(digest, null, 2) + '\n').toString('base64');
      // 不传 sha，远端已有文件时拒绝覆盖。
      await request(repo + '/contents/' + file, 'PUT', headers, JSON.stringify({
        message: 'GroupSentry ' + filename, content
      }));
    } };
  }
  if (name === 'webhook' && config.webhook.enabled) {
    const url = URL.parse(env(config.webhook.urlEnv));
    if (!url || url.username || url.password || url.hash || (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) {
      throw new DeliveryError('Webhook 需使用 HTTPS 或本机 HTTP 地址');
    }
    return { target:url.href, async send(request, id) {
      await request(url.href, 'POST', { 'Idempotency-Key':id }, JSON.stringify(digest));
    } };
  }
  throw new DeliveryError('渠道未启用');
}
