import { stripVTControlCharacters } from 'node:util';

export function singleLine(body: string) {
  return stripVTControlCharacters(body).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}

function maskNumber(value: string, index: number, input: string) {
  const prefix = input.slice(Math.max(0, index - 16), index);
  const suffix = input.slice(index + value.length, index + value.length + 10);
  if (/^(?:19|20)\d{6}$/.test(value) && /(?:日期|时间|提交|报名|截止|截至|至|从|到|于)[：:\s]*$/u.test(prefix)) {
    const date = value.slice(0,4) + '-' + value.slice(4,6) + '-' + value.slice(6);
    const timestamp = Date.parse(date);
    if (Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(date)) return date;
  }
  if (value.length <= 8 && /(?:奖金|奖励|金额|预算)[：:\s]*$/u.test(prefix) && /^\s*元/u.test(suffix)) return value;
  return '[号码]';
}

export function redact(body: string): string {
  return body
    .replace(/[\w.+-]{1,128}@[\w.-]{1,253}\.[a-z]{2,63}/gi, '[邮箱]')
    .replace(/\d{17}[\dXx]|\d{15}(?!\d)/g, '[证件号]')
    .replace(/(?:\+?86[ .-]?)?1[3-9]\d[ .-]?\d{4}[ .-]?\d{4}/g, '[手机]')
    .replace(/(?:姓名|联系人|负责人)\s*[:：]\s*[\p{Script=Han}·]{2,8}/gu, '[姓名]')
    .replace(/\d{6,}/g, maskNumber);
}

// 先区分中文标点与网址中的 ASCII 标点，再做全角数字等字符的规范化。
export function externalText(body: string) {
  const links = /(?:https?:\/\/|www\.)[^\s，。；！？、<>【】（）]+/gi;
  return redact(singleLine(body).replace(links, '[链接]').normalize('NFKC')
    .replace(links, '[链接]')
    .replace(/(?:Bearer\s+|sk-|gh[pousr]_|github_pat_)[\w./+=-]{6,}/gi, '[凭据]'));
}
