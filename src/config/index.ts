import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { adapterSchema } from '../adapter/config.js';
import { storeSchema } from '../store/config.js';
import { filterSchema } from '../filter/config.js';
import { digestSchema } from '../digest/config.js';
import { sinkSchema } from '../sink/config.js';
import { schedulerSchema } from '../scheduler/config.js';

export const configSchema = z.strictObject({
  adapter: adapterSchema,
  store: storeSchema,
  filter: filterSchema,
  digest: digestSchema,
  sink: sinkSchema,
  scheduler: schedulerSchema
});
export type Config = z.infer<typeof configSchema>;
export class ConfigError extends Error {}

// 只显示 schema 定义的字段路径。原始解析错误可能含有整行密钥。
function describe(issue: z.core.$ZodIssue): string {
  const path = issue.path.join('.') || '根节点';
  switch (issue.code) {
    case 'unrecognized_keys': return path + ' 下有未定义的字段，请对照示例检查拼写';
    case 'invalid_type': {
      const labels: Record<string, string> = {
        string: '文本', number: '数字', int: '整数', boolean: '布尔值', array: '列表', object: '对象'
      };
      return path + ' 缺失或类型有误，应为' + (labels[issue.expected] ?? '规定的类型');
    }
    case 'invalid_union': return path + ' 应为 true 或 false';
    case 'invalid_value': return path + ' 的可选值为 ' + issue.values.join(' / ');
    case 'custom':
    case 'too_small':
    case 'invalid_format': return path + ' — ' + issue.message;
    default: return path + ' 的值不符合要求';
  }
}

export function parseConfig(source: string): Config {
  const doc = parseDocument(source, { prettyErrors: false, uniqueKeys: true });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) {
    const line = source.slice(0, problem.pos[0]).split('\n').length;
    const hint = problem.code === 'DUPLICATE_KEY' ? '字段重复' : '请检查缩进、引号和冒号';
    throw new ConfigError(`YAML 第 ${line} 行有误，${hint}`);
  }
  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new ConfigError('无法解析 YAML，请移除别名并使用普通字段');
  }
  const result = configSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(result.error.issues.map(describe).join('\n'));
  return result.data;
}

export async function loadConfigSnapshot(file = 'config.yaml') {
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ConfigError('找不到配置文件。请复制 config.example.yaml 为 config.yaml，或指定已有文件路径');
    }
    throw new ConfigError('读取配置失败，请检查文件路径和读取权限');
  }
  const config = parseConfig(source);
  if (config.store.path !== ':memory:') config.store.path = resolve(dirname(file), config.store.path);
  // 常驻进程不能沿用已撤销的白名单或目标。相同路径被原子替换时也要识别。
  const current = () => {
    try { return readFileSync(file, 'utf8') === source; }
    catch { return false; }
  };
  return { config, current };
}

export async function loadConfig(file = 'config.yaml'): Promise<Config> {
  return (await loadConfigSnapshot(file)).config;
}
