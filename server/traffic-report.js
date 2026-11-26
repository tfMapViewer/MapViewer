// Run on the host with DATA_DIR set, or inside the production container.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { COMMUNITY_SCOPE, LOCAL_OPEN_SCOPE, SAVE_PREFIX } from './traffic.js';

const days = Number(process.argv[2] ?? 7);
if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error('统计天数应为 1 到 366');
const sha = process.argv[3]?.toLowerCase();
if (sha !== undefined && !/^[a-f0-9]{64}$/.test(sha)) throw new Error('请输入原始 .sav 文件的完整 SHA-256');
const db = new DatabaseSync(join(process.env.DATA_DIR || 'data', 'app.db'), { readOnly: true });
const since = '-' + (days - 1) + ' days';
const daily = db.prepare(`
  WITH RECURSIVE dates(day) AS (
    SELECT max(date('now','+8 hours',?), coalesce((SELECT min(day) FROM traffic_daily),date('now','+8 hours')))
    UNION ALL SELECT date(day,'+1 day') FROM dates WHERE day < date('now','+8 hours')
  )
  SELECT dates.day AS 日期, coalesce(t.visitors,0) AS 访客, coalesce(t.views,0) AS 浏览次数,
    coalesce(c.visitors,0) AS 社区列表访客, coalesce(c.views,0) AS 社区进入次数,
    coalesce(l.visitors,0) AS 本地打开人数, coalesce(l.views,0) AS 本地打开次数,
    strftime('%H:%M:%S',t.last_seen/1000,'unixepoch','+8 hours') AS 最后访问
  FROM dates LEFT JOIN traffic_daily t ON t.day=dates.day AND t.map_id=''
  LEFT JOIN traffic_daily c ON c.day=dates.day AND c.map_id=?
  LEFT JOIN traffic_daily l ON l.day=dates.day AND l.map_id=? ORDER BY dates.day DESC
`).all(since, COMMUNITY_SCOPE, LOCAL_OPEN_SCOPE);
const maps = db.prepare(`
  SELECT 日期, 地图, ID, 访客, 打开次数 FROM (
    SELECT t.day AS 日期, coalesce(m.title,'已删除地图') AS 地图, t.map_id AS ID,
      t.visitors AS 访客, t.views AS 打开次数,
      row_number() OVER (PARTITION BY t.day ORDER BY t.visitors DESC,t.views DESC,t.map_id) AS position
    FROM traffic_daily t LEFT JOIN maps m ON m.id=t.map_id
    WHERE t.map_id<>'' AND t.map_id NOT GLOB '@*' AND t.day>=date('now','+8 hours',?)
  ) WHERE position<=10 ORDER BY 日期 DESC,position
`).all(since);

console.log('每日访问（香港时间，同一浏览器当天计一次访客）');
console.table(daily);
console.log('每日热门地图（按独立访客排名，每天前十）');
if (maps.length) console.table(maps);
else console.log('所选期间还没有地图打开记录。');
if (sha) {
  const saves = db.prepare(`
    SELECT day AS 日期, visitors AS 访客, views AS 打开次数 FROM traffic_daily
    WHERE map_id=? AND day>=date('now','+8 hours',?) ORDER BY day DESC
  `).all(SAVE_PREFIX + sha, since);
  console.log('本地存档 ' + sha);
  if (saves.length) console.table(saves);
  else console.log('所选期间没有这个指纹的本地打开记录。');
}
db.close();
