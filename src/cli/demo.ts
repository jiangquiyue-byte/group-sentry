import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/index.js';
import { ingest } from '../collector.js';
import { Store } from '../store/index.js';
import { report } from '../digest/index.js';

export async function demo(json = false) {
  const config = await loadConfig(fileURLToPath(new URL('../../config.example.yaml', import.meta.url)));
  // 即使用户修改了示例配置，演示也不能把内容发往模型。
  config.digest.llm.enabled = false;
  const store = new Store(':memory:');
  try {
    const accept = ingest(config, store);
    const now = new Date('2026-01-02T19:50:00+08:00');
    const base = now.getTime() / 1000 - 8 * 3600;
    const notice = '校园创意比赛报名周五截止，联系 team@example.invalid';
    const sample = [
      [1, 1, notice], [1, 1, notice], [2, 1, notice],
      [2, 2, '晚上吃什么'], [1, 3, '广告 代报名'],
      [3, 4, '群外的比赛信息'], [1, 5, '[CQ:at,qq=all] 明天改到二楼集合']
    ] as const;
    const counts = { inserted: 0, duplicate: 0, ignored: 0 };
    for (const [group_id, message_id, message] of sample) {
      const state = accept({
        post_type: 'message', message_type: 'group', group_id, message_id, user_id: 9,
        message, time: base + (message_id - 1) * 900
      }, now.getTime() / 1000);
      counts[state]++;
    }
    if (json) return await report(config, store, now, true);
    return [
      '离线演示 · 虚构数据，仅使用内存数据库',
      `输入 ${sample.length} 条，入库 ${counts.inserted} 条，重复 ${counts.duplicate} 条，忽略 ${counts.ignored} 条`,
      await report(config, store, now)
    ].join('\n');
  } finally { store.close(); }
}
