import { launch } from './launch.js';

const args = process.argv.slice(2);
const index = args.indexOf('--format');
const format = index < 0 ? 'json' : args.splice(index, 2)[1];
const server = launch(args);
if (!server || !format || !['json', 'stdio', 'servers', 'toml'].includes(format)) {
  console.error('用法  npm run --silent mcp:config -- [--format json|stdio|servers|toml] [--demo|配置路径]');
  process.exitCode = 1;
} else if (format === 'toml') {
  const quote = (value: string) => JSON.stringify(value).replaceAll('\u007f', '\\u007f');
  console.log('[mcp_servers.group-sentry]\ncommand = ' + quote(server.command)
    + '\nargs = [' + server.args.map(quote).join(', ') + ']');
} else {
  const key = format === 'servers' ? 'servers' : 'mcpServers';
  const spec = format === 'json' ? server : { type: 'stdio', ...server };
  console.log(JSON.stringify({ [key]: { 'group-sentry': spec } }, null, 2));
}
