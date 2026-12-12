import { stripVTControlCharacters } from 'node:util';

export function singleLine(body: string) {
  return stripVTControlCharacters(body).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}

export function redact(body: string): string {
  return body
    .replace(/[\w.+-]{1,128}@[\w.-]{1,253}\.[a-z]{2,63}/gi, '[邮箱]')
    .replace(/\d{17}[\dXx]|\d{15}(?!\d)/g, '[证件号]')
    .replace(/(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}/g, '[手机]')
    .replace(/(?:姓名|联系人|负责人)\s*[:：]\s*[\p{Script=Han}·]{2,8}/gu, '[姓名]')
    .replace(/\d{6,}/g, '[号码]');
}

// 给 Agent 和投递渠道的候选额外移除链接、邀请参数和常见密钥形式。
export function externalText(body: string) {
  return redact(singleLine(body).normalize('NFKC')
    .replace(/(?:https?:\/\/|www\.)[^\s，。；！？、<>]+/gi, '[链接]')
    .replace(/(?:Bearer\s+|sk-|gh[pousr]_|github_pat_)[\w./+=-]{6,}/gi, '[凭据]'));
}
