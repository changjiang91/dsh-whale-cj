/**
 * 把鲸的两本日记补写进记忆插件（dsh-memcore）的 diary 表（2026-12-23）。
 *
 * 为什么在鲸这边做、而不是改 memcore：
 *   · memcore 只在「启动时」和「面板点汇入」时才读这两本日记，鲸刷完视频写完日记不会自动进去；
 *   · memcore 是会升级的包，改它下次更新就被覆盖；而记忆的源头本来就在鲸这里。
 *
 * 安全边界：
 *   · 只做「补写缺的」——靠 diary.hash 唯一约束 + INSERT OR IGNORE 去重，重复跑不会长第二份；
 *   · hash 算法与 memcore 的 addDiary 完全一致（sha1('diary|day|归一化正文')），所以两边交叉写也不会重复；
 *   · 库不存在 / diary 表不存在 / node:sqlite 不可用 / 写失败 → 一律返回 0，绝不影响巡检主流程。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

/** 与 memcore lib/text.js 的 normalize 保持一致 */
function normalize(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function hashOf(text) {
  return createHash('sha1').update(normalize(text)).digest('hex')
}

/**
 * 按 `## YYYY-MM-DD` 切小节。鲸的标题形如 `## 2026-11-21 · 暂停`，
 * 也有 `## 看过` 这种非日期标题（会被跳过）。
 */
export function parseDiarySections(text) {
  const out = []
  const parts = String(text ?? '').split(/\r?\n(?=##\s)/)
  for (const part of parts) {
    const m = part.match(/^##\s*\[?(\d{4}-\d{2}-\d{2})\]?[^\n]*\n?([\s\S]*)$/)
    if (!m) continue
    const body = m[2].trim()
    if (body.length < 10) continue
    out.push({ day: m[1], text: body.slice(0, 1500) })
  }
  return out
}

/**
 * 跑一次同步。返回新写入的条数（0 表示没有新内容或环境不支持）。
 * @param {{dshHome?:string, files?:string[], log?:(m:string)=>void}} opts
 */
export function syncDiaryToMemory({ dshHome, files = ['whale-diary.md', 'whale-diary-private.md'], log = () => {} } = {}) {
  try {
    const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
    if (!sqlite) return 0
    const base = process.env.DSH_HOME || dshHome
    if (!base) return 0
    const dbFile = path.join(base, 'memory-core', 'memory.db')
    if (!fs.existsSync(dbFile)) return 0

    const sections = []
    for (const name of files) {
      const file = path.join(base, name)
      if (!fs.existsSync(file)) continue
      let text = ''
      try { text = fs.readFileSync(file, 'utf8') } catch { continue }
      const tag = 'sync:' + path.basename(name, '.md')
      for (const s of parseDiarySections(text)) sections.push({ ...s, tag })
    }
    if (!sections.length) return 0

    const db = new sqlite.DatabaseSync(dbFile)
    let added = 0
    try {
      try { db.exec('PRAGMA busy_timeout = 3000') } catch {}
      const has = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='diary'").get()
      if (!has) return 0
      const stmt = db.prepare('INSERT OR IGNORE INTO diary (id, ts, day, text, tags, hash) VALUES (?,?,?,?,?,?)')
      for (const s of sections) {
        const body = normalize(s.text)
        if (!body) continue
        const hash = hashOf(`diary|${s.day}|${body}`)
        const ts = Date.parse(s.day + 'T12:00:00') || Date.now()
        const info = stmt.run(randomUUID(), ts, s.day, body, s.tag, hash)
        if (Number(info?.changes || 0) > 0) added += 1
      }
    } finally {
      try { db.close() } catch {}
    }
    if (added) log(`[bili-whale] 日记已汇入记忆库 ${added} 条`)
    return added
  } catch {
    return 0
  }
}
