export interface Message {
  groupId: string;
  messageId: string;
  senderId: string;
  time: number;
  body: string;
  mentionAll: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function id(value: unknown, signed = false): string | null {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  const text = String(value);
  return (signed ? /^-?(0|[1-9]\d*)$/ : /^[1-9]\d*$/).test(text) ? text : null;
}

// CQ 码先分段再反转义，避免普通文本中的转义内容触发 @全体。
function content(value: unknown) {
  let mentionAll = false;
  function at(all: boolean) {
    if (all) mentionAll = true;
    return all ? '[@全体]' : '[@]';
  }
  let body = '';
  if (typeof value === 'string') {
    body = value.replace(/\[CQ:([a-zA-Z_]+)(,[^\]]*)?\]/g, (_, type, data: string = '') =>
      type === 'at' ? at(data.split(',').includes('qq=all')) : ' ')
      .replaceAll('&#91;', '[').replaceAll('&#93;', ']').replaceAll('&amp;', '&');
  } else if (Array.isArray(value)) {
    body = value.map(part => {
      if (!record(part) || !record(part.data)) return '';
      if (part.type === 'text' && typeof part.data.text === 'string') return part.data.text;
      if (part.type === 'at') return at(part.data.qq === 'all');
      return ' ';
    }).join('');
  }
  return { body: body.replaceAll('\0', '').trim(), mentionAll };
}

export function toMessage(event: unknown, allowed: ReadonlySet<string>): Message | null {
  if (!record(event) || event.post_type !== 'message' || event.message_type !== 'group') return null;
  const groupId = id(event.group_id);
  if (!groupId || !allowed.has(groupId)) return null;
  const senderId = id(event.user_id ?? (record(event.sender) ? event.sender.user_id : null));
  const messageId = id(event.message_id, true);
  const time = event.time;
  if (!senderId || !messageId || typeof time !== 'number' || !Number.isSafeInteger(time)
    || time <= 0 || time > 253402300799) return null;
  const text = content(event.message);
  return text.body ? { groupId, senderId, messageId, time, ...text } : null;
}
