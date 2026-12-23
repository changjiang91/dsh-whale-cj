// 评论配额闸门：每天限量、间隔限制、同一条视频只评一次、夜里不发
// 抖音对短时间高频评论很敏感（会弹「操作过于频繁」甚至禁言），所以卡得比 B 站更死
//
// 2026-12-22：配额改成从 ~/.dsh/bili-whale.config.json 的 douyin 段读（设置页「抖音」分区），
// 环境变量仍然可以覆盖，方便临时调试。两边共用同一份配置，不再有两套真相。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = process.env.USERPROFILE || os.homedir()
const DIR = path.join(HOME, '.dsh')
const FILE = path.join(DIR, 'whale-feed-quota.json')
const LOG = path.join(DIR, 'whale-feed-log.jsonl')
const CFG_FILE = path.join(DIR, 'bili-whale.config.json')

function readCfg() {
  try { return JSON.parse(readFileSync(CFG_FILE, 'utf8')) || {} } catch { return {} }
}

/** 当前生效的限制（每次现读配置，改了设置立刻生效，不用重启） */
export function limits() {
  const d = readCfg().douyin || {}
  const num = (v, def) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : def)
  return {
    enabled: d.enabled !== false,
    mode: d.mode === 'auto' ? 'auto' : 'draft',
    // 2026-12-23 主人反馈「改了上限还显示 20」：原来这里允许环境变量 WHALE_FEED_DAILY_MAX
    // 盖掉配置，一个看不见的 env 可以把设置页填的值永远压在 20。改成只认配置文件。
    dailyMax: num(d.dailyMax, 5),
    gapMinutes: num(d.gapMinutes, 10),
    nightOff: d.nightOff !== false,
    nightFrom: num(d.nightFrom, 1),
    nightTo: num(d.nightTo, 6),
    feedPages: num(d.feedPages, 2),
    frameCount: num(d.frameCount, 3),
    frameIntervalMs: num(d.frameIntervalMs, 1800),
    hear: d.hear !== false,
    hearMaxSeconds: num(d.hearMaxSeconds, 180),
    localOcr: d.localOcr === true,   // 抽帧后用系统自带 OCR 读画面文字（默认关：实测对描边艺术字幕识别差）
    asr: {
      // local = 本机 SenseVoice；cloud = 智谱 GLM-ASR；auto = 本地装了就用本地
      engine: ['local', 'cloud', 'auto'].includes(d.asr?.engine) ? d.asr.engine : 'auto',
      sherpa: d.asr?.sherpa || {},
      threads: num(d.asr?.threads, 2),
      punct: d.asr?.punct !== false,
      model: String(d.asr?.model || '').trim(),
      apiKey: String(d.asr?.apiKey || '').trim(),
    },
    schedule: {
      enabled: d.schedule?.enabled !== false,
      dailyMax: num(d.schedule?.dailyMax, 2),
      minGapMin: num(d.schedule?.minGapMin, 180),
    },
    // 2026-12-23：刷到值得的视频，怎么告诉主人 —— 跟 B 站那套"评论区 @ / 私信"对齐
    //   off = 不打扰（只看不说）；dm = 私信给主人；at = 在视频评论区发一条 @ 主人的评论
    shareToOwner: {
      enabled: d.shareToOwner?.enabled === true,
      via: ['off', 'dm', 'at'].includes(d.shareToOwner?.via) ? d.shareToOwner.via : 'off',
      ownerName: String(d.shareToOwner?.ownerName || '').trim(), // 主人在抖音的昵称 / 备注名
      dailyMax: num(d.shareToOwner?.dailyMax, 2),
    },
  }
}

/** 兼容旧调用：需要单个值时用它，避免每次写 limits().xxx */
export const LIMITS = new Proxy({}, {
  get: (_t, k) => limits()[k],
  has: (_t, k) => k in limits(),
  ownKeys: () => Object.keys(limits()),
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
})

function today() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function ensureDir() {
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true })
}

export function load() {
  try {
    const raw = JSON.parse(readFileSync(FILE, 'utf8'))
    return { date: today(), count: 0, lastAt: 0, commented: {}, ...raw }
  } catch {
    return { date: today(), count: 0, lastAt: 0, commented: {} }
  }
}

function save(state) {
  ensureDir()
  const trimmed = { ...state }
  // 只留最近 500 条已评记录，避免文件无限膨胀
  const keys = Object.keys(trimmed.commented || {})
  if (keys.length > 500) {
    const sorted = keys.sort((a, b) => (trimmed.commented[a]?.at ?? 0) - (trimmed.commented[b]?.at ?? 0))
    for (const k of sorted.slice(0, keys.length - 500)) delete trimmed.commented[k]
  }
  writeFileSync(FILE, JSON.stringify(trimmed, null, 2))
}

// 判断现在能不能发评论
export function canComment({ awemeId, ignoreQuota = false } = {}) {
  const L = limits()
  const st = load()
  const now = Date.now()
  const day = today()
  const used = st.date === day ? st.count : 0
  const lastAt = st.lastAt || 0

  if (awemeId && st.commented?.[awemeId]) {
    return { ok: false, reason: '这条视频之前评过了，不重复评', used, left: L.dailyMax - used, date: day }
  }
  if (ignoreQuota) {
    return { ok: true, reason: '', used, left: L.dailyMax - used, date: day }
  }
  if (!L.enabled) {
    return { ok: false, reason: '抖音通道在设置里被关掉了（设置 → 刷视频 → 抖音 → 启用抖音通道）', used, left: 0, date: day }
  }
  if (L.nightOff) {
    const h = new Date().getHours()
    const inNight = L.nightFrom <= L.nightTo
      ? (h >= L.nightFrom && h < L.nightTo)
      : (h >= L.nightFrom || h < L.nightTo)   // 跨零点，比如 23 点到 6 点
    if (inNight) {
      return { ok: false, reason: `现在是 ${h} 点，夜里 ${L.nightFrom}–${L.nightTo} 点不发评论`, used, left: L.dailyMax - used, date: day }
    }
  }
  if (used >= L.dailyMax) {
    return { ok: false, reason: `今天已经评了 ${used} 条，到日上限 ${L.dailyMax} 条了`, used, left: 0, date: day }
  }
  const gap = L.gapMinutes * 60 * 1000
  if (lastAt && now - lastAt < gap) {
    const waitMin = Math.ceil((gap - (now - lastAt)) / 60000)
    return { ok: false, reason: `离上一条评论还不到 ${L.gapMinutes} 分钟，再等约 ${waitMin} 分钟`, used, left: L.dailyMax - used, date: day }
  }
  return { ok: true, reason: '', used, left: L.dailyMax - used, date: day }
}

export function markComment({ awemeId, text, mode, ok = true, title = '' }) {
  const st = load()
  const day = today()
  if (st.date !== day) {
    st.date = day
    st.count = 0
  }
  if (ok) {
    st.count = (st.count || 0) + 1
    st.lastAt = Date.now()
    st.commented = st.commented || {}
    st.commented[awemeId] = { at: Date.now(), mode, text: String(text).slice(0, 120) }
  }
  save(st)
  try {
    ensureDir()
    appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), awemeId, mode, ok, title: String(title).slice(0, 80), text: String(text).slice(0, 300) }) + '\n')
  } catch {
    // 写日志失败不影响主流程
  }
  return st
}

export function summary() {
  const L = limits()
  const st = load()
  const day = today()
  return {
    date: day,
    used: st.date === day ? st.count || 0 : 0,
    max: L.dailyMax,
    gapMinutes: L.gapMinutes,
    mode: L.mode,
    enabled: L.enabled,
    lastAt: st.lastAt ? new Date(st.lastAt).toLocaleString('zh-CN') : '',
    totalCommented: Object.keys(st.commented || {}).length,
  }
}
