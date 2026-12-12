import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Message } from '../adapter/event.js';

const APP_ID = 0x47534e31; // GSN1，防止把已有的其他数据库当成新项目的消息库
export const nowSeconds = () => Math.floor(Date.now() / 1000);

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string, readOnly = false) {
    if (!readOnly && path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = this.db = new DatabaseSync(path, { readOnly });
    try {
      db.exec('PRAGMA busy_timeout = 3000');
      const appId = db.prepare('PRAGMA application_id').get()?.application_id;
      if (appId !== APP_ID) {
        if (readOnly || appId !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
          throw new Error('数据库不属于 GroupSentry');
        }
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE messages (
            groupId TEXT NOT NULL, messageId TEXT NOT NULL, senderId TEXT NOT NULL,
            time INTEGER NOT NULL, body TEXT NOT NULL, mentionAll INTEGER NOT NULL,
            PRIMARY KEY(groupId, messageId)
          ) STRICT;
          CREATE INDEX messages_time ON messages(time);
          CREATE TABLE health (
            id INTEGER PRIMARY KEY CHECK(id=1), heartbeat INTEGER NOT NULL,
            connected INTEGER NOT NULL, lastFrame INTEGER NOT NULL
          ) STRICT;
          PRAGMA application_id = ${APP_ID};
          COMMIT;`);
      }
      if (!readOnly) db.exec('PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;');
    } catch (error) {
      db.close();
      throw error;
    }
  }

  insert(m: Message): boolean {
    return this.db.prepare(`INSERT INTO messages(groupId,messageId,senderId,time,body,mentionAll)
      VALUES(?,?,?,?,?,?) ON CONFLICT(groupId,messageId) DO NOTHING`)
      .run(m.groupId, m.messageId, m.senderId, m.time, m.body, Number(m.mentionAll)).changes === 1;
  }

  window(start: number, end: number): Message[] {
    const rows = this.db.prepare(`SELECT * FROM messages WHERE time >= ? AND time < ?
      ORDER BY time, rowid`).all(start, end);
    return rows.map(row => ({
      groupId: String(row.groupId), messageId: String(row.messageId), senderId: String(row.senderId),
      time: Number(row.time), body: String(row.body), mentionAll: Boolean(row.mentionAll)
    }));
  }

  prune(before: number) {
    return this.db.prepare('DELETE FROM messages WHERE time < ?').run(before).changes;
  }

  // 只在显式投递时建表。主键由渠道、目标和时间窗的哈希组成，不记录正文或令牌。
  claimDelivery(key: string) {
    this.db.exec(`CREATE TABLE IF NOT EXISTS deliveries (
      id TEXT PRIMARY KEY, state TEXT NOT NULL, updated INTEGER NOT NULL
    ) STRICT`);
    const result = this.db.prepare("INSERT OR IGNORE INTO deliveries VALUES(?, 'pending', ?)")
      .run(key, nowSeconds());
    if (result.changes) return 'claimed';
    return this.db.prepare('SELECT state FROM deliveries WHERE id=?').get(key)?.state === 'sent'
      ? 'sent' : 'pending';
  }

  finishDelivery(key: string, success: boolean) {
    if (success) this.db.prepare("UPDATE deliveries SET state='sent', updated=? WHERE id=?").run(nowSeconds(), key);
    else this.db.prepare("DELETE FROM deliveries WHERE id=? AND state='pending'").run(key);
  }

  beat(connected: boolean, lastFrame: number, now = nowSeconds()) {
    this.db.prepare('INSERT OR REPLACE INTO health VALUES(1,?,?,?)').run(now, Number(connected), lastFrame);
  }

  health(now = nowSeconds()) {
    const row = this.db.prepare('SELECT * FROM health WHERE id=1').get();
    if (!row) return '未启动';
    if (now - Number(row.heartbeat) > 180) return '采集心跳过期';
    if (!row.connected) return '未连接';
    if (!row.lastFrame) return '已连接，等待首个事件';
    return now - Number(row.lastFrame) > 180 ? '连接静默超过 180 秒' : '近期收到事件';
  }

  close() { this.db.close(); }
}
