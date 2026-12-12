import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { launch } from './launch.js';

async function main() {
  const args = process.argv.slice(2);
  const mode = args.shift();
  const query = mode === 'query';
  const window = query ? args.shift() : args[0] === '--demo' ? 'latest' : 'current';
  const server = launch(args);
  if (!server || (mode !== 'check' && !query) || (window !== 'current' && window !== 'latest')) {
    console.error('用法  npm run --silent mcp:check -- [--demo|配置路径] 或 mcp:query -- current|latest [--demo|配置路径]');
    process.exitCode = 1;
    return;
  }

  const client = new Client({ name: 'group-sentry-local', version: '0.0.0' });
  const call = async (name: string, params: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: params });
    if (reply.isError || !reply.structuredContent) throw Error();
    return z.record(z.string(), z.unknown()).parse(reply.structuredContent);
  };
  try {
    await client.connect(new StdioClientTransport({ ...server, stderr: 'ignore' }));
    const status = await call('groupsentry_status', {});
    const { demo, collector, filterEnabled } = status;
    if (demo !== (args[0] === '--demo') || typeof collector !== 'string') throw Error();
    if (filterEnabled !== true) {
      console.error('已连接本机 MCP，但内容过滤已关闭，未读取候选。请核对 filter.enabled。');
      process.exitCode = 1;
      return;
    }
    const page = await call('groupsentry_candidates', { window, limit: query ? 50 : 1 });
    const { total, entries } = page;
    if (page.demo !== demo || !Number.isSafeInteger(total) || !Array.isArray(entries)) throw Error();
    // 自检只输出计数。短命客户端退出后快照失效，不暴露不可用的翻页令牌。
    console.log(JSON.stringify({
      demo, collector, filterEnabled, window, total,
      ...(query && { entries, hasMore: page.nextOffset !== null })
    }));
  } finally {
    await client.close();
  }
}

main().catch(() => {
  console.error('本机 MCP 自检或查询失败，请依次检查编译结果、配置、独立数据库与采集状态。');
  process.exitCode = 1;
});
