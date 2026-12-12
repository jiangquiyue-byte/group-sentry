import { z } from 'zod';

export const nonempty = z.string().trim().min(1, '请填写非空文本');
export const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, '请填写环境变量名');
export const ids = z.array(z.string().regex(/^[1-9]\d*$/, '请用引号包住正整数 ID'))
  .refine(values => new Set(values).size === values.length, '列表中的 ID 不能重复');

export function endpoint(protocols: string[]) {
  return nonempty.refine(value => {
    try {
      const url = new URL(value);
      return protocols.includes(url.protocol) && !!url.hostname &&
        !url.username && !url.password && !url.search && !url.hash;
    } catch {
      return false;
    }
  }, '请填写有效的 ' + protocols.join(' 或 ') + ' 地址，去掉用户信息、查询参数和片段');
}
