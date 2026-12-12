import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConfigError } from '../config/index.js';
import type { Message } from '../adapter/event.js';

const APP_ID = 0x47534e31; // GSN1，防止把已有的其他数据库当成新项目的消息库
export const nowSeconds = () => Math.floor(Date.now() / 1000);
// 容忍读写跨秒，避免系统校时后将很久以前的心跳误当成未来数小时的在线证明。
function recent(timestamp: number, now: number) {
  return timestamp > 0 && timestamp >= now - 180 && timestamp <= now + 5;
}

export class Store {
  private readonly db: DatabaseSync;
  private ownsCollector = false;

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
    return Array.from(this.messages(start, end));
  }

  *messages(start: number, end: number): Generator<Message> {
    const rows = this.db.prepare(`SELECT * FROM messages WHERE time >= ? AND time < ?
      ORDER BY time, rowid`).iterate(start, end);
    for (const row of rows) yield {
      groupId: String(row.groupId), messageId: String(row.messageId), senderId: String(row.senderId),
      time: Number(row.time), body: String(row.body), mentionAll: Boolean(row.mentionAll)
    };
  }

  prune(before: number) {
    return this.db.prepare('DELETE FROM messages WHERE time < ?').run(before).changes;
  }

  // 短事务只用于领取和确认，网络请求期间不占用写锁。
  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  claimDelivery(key: string, ids: string[]) {
    return this.transaction(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, state TEXT NOT NULL, updated INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sent_items (
        delivery TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY(delivery, item)
      ) STRICT;`);
      const previous = this.db.prepare('SELECT state FROM deliveries WHERE id=?').get(key);
      if (previous?.state === 'pending') return { state: 'pending' } as const;
      const sent = new Set(this.db.prepare('SELECT item FROM sent_items WHERE delivery=?').all(key)
        .map(row => String(row.item)));
      if (previous && !sent.size) return { state: 'legacy' } as const;
      const missing = ids.filter(id => !sent.has(id));
      if (!missing.length) return { state: 'sent' } as const;
      this.db.prepare("INSERT OR REPLACE INTO deliveries VALUES(?, 'pending', ?)").run(key, nowSeconds());
      return { state: 'claimed', missing, supplement: sent.size > 0 } as const;
    });
  }

  finishDelivery(key: string, confirmed: string[]) {
    this.transaction(() => {
      const save = this.db.prepare('INSERT OR IGNORE INTO sent_items VALUES(?,?)');
      for (const id of confirmed) save.run(key, id);
      if (this.db.prepare('SELECT 1 FROM sent_items WHERE delivery=? LIMIT 1').get(key)) {
        this.db.prepare("UPDATE deliveries SET state='sent', updated=? WHERE id=?").run(nowSeconds(), key);
      } else {
        this.db.prepare("DELETE FROM deliveries WHERE id=? AND state='pending'").run(key);
      }
    });
  }

  acquireCollector() {
    this.transaction(() => {
      this.db.exec('CREATE TABLE IF NOT EXISTS collector_owner(id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER NOT NULL) STRICT');
      const owner = this.db.prepare('SELECT pid FROM collector_owner WHERE id=1').get();
      if (owner) {
        const pid = Number(owner.pid);
        let active = true;
        // 信号 0 只查询进程是否存在，不终止进程。仅接管明确不存在的进程留下的记录。
        try { process.kill(pid, 0); }
        catch (error) { active = (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
        if (active) throw new ConfigError('此数据库已有采集器在运行，请勿重复启动。');
      }
      this.db.prepare('INSERT OR REPLACE INTO collector_owner VALUES(1,?)').run(process.pid);
    });
    this.ownsCollector = true;
  }

  releaseCollector() {
    if (this.ownsCollector) {
      this.db.prepare('DELETE FROM collector_owner WHERE id=1 AND pid=?').run(process.pid);
      this.ownsCollector = false;
    }
  }

  beat(connected: boolean, lastFrame: number, now = nowSeconds(), upstreamOffline = false) {
    const state = !connected ? 0 : upstreamOffline ? -1 : 1;
    this.db.prepare('INSERT OR REPLACE INTO health VALUES(1,?,?,?)').run(now, state, lastFrame);
  }

  health(now = nowSeconds()) {
    const row = this.db.prepare('SELECT * FROM health WHERE id=1').get();
    if (!row) return '未启动';
    if (!recent(Number(row.heartbeat), now)) return '采集心跳过期';
    if (!row.connected) return '未连接';
    if (row.connected === -1) return '协议端报告离线或异常';
    if (!row.lastFrame) return '已连接，等待首个事件';
    if (Number(row.lastFrame) > now + 5) return '最近事件时间异常，请检查系统时间';
    return recent(Number(row.lastFrame), now) ? '近期收到事件' : '连接静默超过 180 秒';
  }

  alertHealth(now = nowSeconds()) {
    const row = this.db.prepare('SELECT * FROM health WHERE id=1').get();
    if (!row || !recent(Number(row.heartbeat), now)) return 'unknown' as const;
    if (row.connected !== 1) return 'offline' as const;
    if (!recent(Number(row.lastFrame), now)) return 'collector' as const;
    return 'healthy' as const;
  }

  close() {
    try { this.releaseCollector(); }
    finally { this.db.close(); }
  }
}
