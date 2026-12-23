import { AuthError, createCredentialStore, parseManualCookie } from './credentials.js'
import { QrAuth, verifyAccount } from './auth.js'
import { guardedFetch as fetch, RISK_DEFAULTS } from '../tools/lib/traffic.mjs'
/**
 * dsh-bili-whale —— 宿主侧插件（设置壳）
 *
 * 职责只有三件：
 *   1. 设置页：DSH 客户端 section「设置 → 刷视频」（lib/client.js）
 *   2. 配置读写：GET/POST /dsh-bili/api/settings → 读写 ~/.dsh/bili-whale.config.json
 *      （与 bilibili-tools 里的 lib/config.mjs 共用同一份文件 —— 不搞两套配置）
 *   3. 依赖体检：GET /dsh-bili/api/deps → 跑 `node <tools>/bili.mjs deps --json`
 *      （这就是"装完之后让 agent/用户自己确认依赖能不能用"）
 *
 * 凭据（cookie）**单独写**到 ~/.bili-ai/credentials.json，且**永远不回显**。
 *
 * 所有路由都过一遍 connection.requestRejection 的信任栅栏：DSH 的 Web 端口是回环地址，
 * 但浏览器里任何一个网页都能向回环发请求 —— 不加栅栏等于把配置与账号凭据开放给任意页面。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startScheduler, memoryPersonaText, resolvePersona } from './scheduler.js'
import { resolveWorkDir } from './work-dir.js'
import { resolveNodeRuntime, nodeEnv } from './node-runtime.js'
import { HOME, DSH_HOME, configPath, credentialsPath } from '../tools/lib/paths.mjs'
// 2026-12-22：抖音通道并入本包（原独立插件 dsh-whale-feed-cj）
import { registerDouyin } from './douyin/tools.js'
import { summary as douyinSummary, limits as douyinLimits } from './douyin/store.js'
import { seedVisionConfig, usableEngines, readVisionConfig } from './douyin/vision.js'

/** 生物钟状态：{ ok, reason, at } —— 设置页/体检用它回答「时钟是不是活的」 */
let SCHED_STATUS = { ok: false, reason: "未初始化", at: null }



/**
 * execFile 的安全包装：NODE_EXE 解析失败时不让 execFile(null, …) 抛 TypeError，
 * 而是把原因通过回调交给调用方（设置页就能显示真因，而不是一个空 stdout）。
 */
function execNode(args, options, cb) {
  if (!NODE_EXE) {
    const msg = globalThis.__biliWhaleNodeError || '未找到可用的 node 运行时'
    cb?.(new Error(msg), '', msg)
    return null
  }
  return execFile(NODE_EXE, args, { ...options, env: { ...nodeEnv(DSH_HOME), ...options?.env } }, cb)
}


// 2026-10-19：真 node 路径（Electron 的 process.execPath 是 Harness.exe ✗ 跑不了 node 脚本）
const NODE_EXE = (() => {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  try {
    return resolveNodeRuntime(dshHome)
  } catch (e) {
    // 不静默回退：process.execPath 在桌面端是 Electron 主程序，跑不了脚本。
    // 这里只记录，具体失败由各调用点按自身语义报出（设置页体检会显示原因）。
    globalThis.__biliWhaleNodeError = String(e?.message ?? e)
    return null
  }
})()

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CFG_FILE = configPath
const CRED_FILE = credentialsPath
// 2026-10-21 修 Issue #6：她的会话工作目录必须是**专用小目录**，不能用用户主目录 ✗
//   原因：DSH 的 Windows 沙箱会把会话 cwd 当"工作区"，主目录当工作区会让权限/完整性标签
//   影响到主目录下的其它程序（实测有人 DSH / VS Code 起不来）✗
//   放在 ~/.dsh/whale-work 里，范围最小，也不会碰任何别的东西 ✓
const WORK_DIR = path.join(DSH_HOME, 'whale-work')


/** 默认配置（与 lib/config.mjs 的中性默认对齐；这里多一个 toolsPath） */
const DEFAULTS = {
  sessionRotateDays: 0,
  personaOncePerSession: false,
  risk: RISK_DEFAULTS,
  owner: { mid: '', name: '' },
  night: {
    windows: [{ start: '20:00', end: '24:00', wakes: 1 }],
    allDay: false,          // 2026-12-23：全天在线（不按窗口，24 小时里都有可能醒）
    skipChance: 0.3,
    minGapMin: 10, maxVideos: 5,
    watchVideo: true,       // 2026-12-24：看 B 站视频的总开关（关了之后照常写日记，但不选片/深读/收藏/分享）
  },
  preferences: {
    like: ['DSH/AI 工具与插件', '鬼畜与怀旧向剪辑', '猫咪', 'Live2D/模型', 'B站生态八卦'],
    dislike: ['带货', '擦边', '标题党', '纯搬运'],
    keywords: [],
  },
  quota: { shareDaily: 3 },
  diary: { push: true, enabled: true },   // 2026-10-20：写日记不可关；只留"要不要推送"一个开关
  // ④ 2026-10-18：补上 persona / self（和 tools/lib/config.mjs 对齐 ✓ 否则设置页首次打开是空的 ✗）
  // 2026-12-23：mode = auto（记忆库优先，读不到自动降级到小人设）| small（强制只用小人设）
  //   small = 自定义小人设正文，留空用内置那份（lib/small-persona.js）
  persona: { name: '', ownerTitle: '主人', selfClaim: '我', mode: 'auto', small: '' },
  self: { mid: '', name: '' },
  notify: { type: 'none', url: '', template: 'text', cmd: '' },
  // 2026-12-23：B 站 + 抖音共用的「只回多久以内的评论/留言」时间窗（主人要求别分两处）
  //   0 = 不限；null/缺省时回落到旧的 listen.commentLookbackHours / douyin.replyLookbackHours
  replyWindowHours: 24,
  // 2026-12-23：评论/私信回复改成三档 replyMode / dmMode = off | draft | auto
  //   comment / dm 两个布尔字段保留做兼容（旧配置、旧脚本还在读），新代码优先读 *Mode
  // 2026-12-23 再加 floorMode = direct | all
  //   direct = 只回「直接找我说的那句话」
  //   all    = 同一个楼里别人之间新聊的，也算进来（楼中楼）
  listen: { comment: true, readComments: true, replyMode: 'draft', commentIntervalSec: 60, scope: 'both', replyPages: 1, oncePerPerson: false, allDay: false, dm: false, dmMode: 'off', floorMode: 'direct', commentLookbackHours: 24, live: false, liveRoom: '', liveScope: 'owner' },
  share: { aiCommentGuard: false, aiThreshold: 30, enabled: true, via: 'comment', minScore: 13, silentAfterDays: 3, },
  // 2026-12-22：抖音通道的独立开关与配额（设置页「抖音」分区）
  douyin: {
    enabled: true,            // 总开关：关掉后评论类工具直接拒绝，刷视频/看视频仍可用
    mode: 'draft',            // draft = 半自动（填好等你点）；auto = 全自动低配额
    dailyMax: 5,              // 每天最多发几条评论
    gapMinutes: 10,           // 两条之间至少隔几分钟
    nightOff: true,           // 夜里不发
    nightFrom: 1,             // 从几点开始不发
    nightTo: 6,               // 到几点恢复
    feedPages: 2,             // douyin_feed 默认滚几屏
    frameCount: 0,            // 每条视频看几帧画面（0 = 自动，按片长算 6~16 帧；1~16 = 固定张数）
    frameIntervalMs: 1800,    // 只在退回截屏时才用的间隔（走视频流时不看这个值）
  gridVision: 'api',       // 九宫格怎么读：api = 外部视觉转文字 / self = 她直接看图片
    schedule: { enabled: true, dailyMax: 2, minGapMin: 180 },   // 按作息自己刷抖音
    // 2026-12-23：别人在她自己作品下留言时，她回不回 —— off（不看）/ draft（写好后等你点发送）/ auto（自己发）
    // 2026-12-24：看不看和回不回分开：readComments 管看，replyMode 管回
    readComments: true,       // 发现新留言就告诉她（关掉 = 连看都不看）
    replyMode: 'off',
    replyEveryMin: 30,        // 隔多久去她作品下面看一次新留言
    replyLookbackHours: 24,   // 2026-12-23：只回多少小时以内的留言（0 = 不限，主人可自己调）
    replyPosts: 2,            // 每次看最近几个作品的评论区（0 = 全部）
    // 2026-12-23：楼中楼 —— direct（只回直接找她的）/ all（楼里别人聊的也接）
    floorMode: 'direct',
    floorMax: 3,              // all 时每次最多点开几个楼（每开一个要等 2.6 秒，太多会慢）
    // 2026-12-23：抖音私信 —— off（不看）/ draft（写好等你点发送）/ auto（自己发）
    dmMode: 'off',
    dmEveryMin: 10,           // 隔多久看一次私信未读
    hear: true,               // 听声音：把音轨转文字（本地免费，云端约 1 分钱/分钟）
    hearMaxSeconds: 180,      // 只转前几分钟，长视频截断
    localOcr: false,          // 抽帧后用系统自带 OCR 读画面文字（默认关：实测对描边艺术字幕识别差）
    asr: {                    // 听声音用哪个引擎
      engine: 'auto',         // local = 本机 SenseVoice（离线免费）；cloud = 智谱 GLM-ASR；auto = 本地装好就用本地
      sherpa: {},             // 本地引擎路径覆盖（留空 = 用她工作目录下的 sherpa-onnx）
      threads: 2,             // 本地识别用几个线程
      punct: true,            // 本地识别结果自动补标点（CT-Transformer，离线）
    },
    // 2026-12-23：刷到值得的视频怎么告诉主人（跟 B 站 share 对齐的三档）
    //   via: off = 只看不说 / dm = 私信给主人 / at = 在视频评论区发一条 @ 主人的评论
    shareToOwner: {
      enabled: false,        // 默认关：先不打扰，想要了在设置页打开
      via: 'off',
      ownerName: '',         // 主人在抖音的昵称（私信找会话、@ 都用它）
      dailyMax: 2,           // 一天最多告诉他几条
    },
  },
  vision: {                   // 内置视觉通道：把画面读成文字（多引擎自动降级）
    enabled: true,
    engines: [],
    concurrency: 3,
    maxOutputTokens: 2000,
    timeoutMs: 60000,
  },
  toolsPath: '',
}

const clone = (o) => JSON.parse(JSON.stringify(o))
const merge = (base, over) => {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(base[k] ?? {}, v) : v
  }
  return out
}

/** 工具链里 bili.mjs 的位置：① 设置里的 toolsPath ② 插件自带的 tools/ ③ 开发目录 */
function resolveBiliMjs() {
  const cfg = readConfig()
  // 2026-10-18：去掉"作者机器"回退 ✗（换机器就是静默失效）→ 只有两个候选：设置里的 toolsPath / 插件自带 tools/ ✓
  return cfg.toolsPath || path.join(HERE, '..', 'tools', 'bili.mjs')
}

function readConfig() {
  let user = {}
  try { user = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) } catch { /* 没配就用默认 */ }
  return { ...merge(DEFAULTS, user), __hasUserFile: Object.keys(user).length > 0 }
}

function writeConfig(next) {
  fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true })
  fs.writeFileSync(CFG_FILE, JSON.stringify(next, null, 2) + '\n')
}

/** 只回"能不能用"，不回显任何凭据内容 */
function credState() {
  try {
    const c = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'))
    return { present: true, hasSess: !!c.sessdata, hasJct: !!c.bili_jct, hasBuvid: !!c.buvid3 }
  } catch { return { present: false, hasSess: false, hasJct: false, hasBuvid: false } }
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export default {
  name: 'dsh-bili-whale',
  // ⚠️ 2026-10-18 踩的坑：这里以前**写了两个 inject 键** ✗ —— 对象字面量后者覆盖前者 →
  //   `sessionController` 没被注入 → 生物钟每 60 秒静默 `return`（不报错、也不干活 ✗）
  //   一个数组写全 ✓
  inject: ['sessionController', 'webServer', 'connection', 'tools', 'systemPrompt'],
  apply(ctx) {

/** 回环快速通道：Host 是 127.0.0.1/localhost/[::1] 时直接算可信。
 *  非回环不能在这里一刀切 —— DSH 允许 `--host <局域网地址>` 部署，
 *  合法浏览器访问时 Host 必然非回环。完整信任判定见 isTrustedReq。 */
function isLoopbackReq(req) {
  const host = String(req.headers?.host ?? '').toLowerCase()
  const h = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1'
}

/** 信任判定沿用 DSH 的 Host/Origin 栅栏：回环、监听绑定地址、trustedHosts 都放行；
 *  连接服务不可用时退回"仅回环"（fail-closed）。放行 Host 不等于放行请求 ——
 *  后面的 requestRejection 仍会校验登录态（未认证返回 401）。 */
function isTrustedReq(req) {
  if (isLoopbackReq(req)) return true
  try {
    const conn = ctx.get('connection') || ctx.connection
    // 2026-12-22：DS 新版把 isTrusted 改名为 isTrustedRequest，两个都认
    if (conn && typeof conn.isTrustedRequest === 'function') return conn.isTrustedRequest(req) === true
    if (conn && typeof conn.isTrusted === 'function') return conn.isTrusted(req) === true
  } catch {}
  return false
}

/** 跨站请求一律拒（DNS rebinding / CSRF）：sec-fetch-site 是浏览器发、网页改不了的 */
function isCrossSite(req) {
  const s = String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase()
  return s === 'cross-site'
}

    // P1-1（Kimi 评审 #8）：这条路以前是 fail-open —— connection 缺失/抛错就**放行** ✗
    // 安全组件的默认值必须是"关"：栅栏不可用 → 拒绝（写操作尤其），只对静态页面留一条活路。
    //
    // 2026-12-22 修 HTTP 503（设置页「读取配置失败」）：
    //   根因 = DS 新版删掉了 connection.requestRejection（官方说明原文：
    //   "Connection removes ... requestRejection ... Use admit instead of requestRejection"）。
    //   旧代码拿不到这个方法 → 走 fail-closed → 每个请求都 503。
    //   现在按「新版 admit → 旧版 requestRejection → 都不可用则只放行回环」三级降级，
    //   并且任何一级都先挡 cross-site。回环放行这个降级只在"本机单用户桌面"场景成立，
    //   风险是同一台机器上的其它网页；isCrossSite 把这条路堵住了。
    function rejected(req, res, { strict = true } = {}) {
      if (isCrossSite(req)) {
        json(res, 403, { ok: false, error: '不受信任的访问来源（cross-site）' })
        return true
      }
      if (isTrustedReq(req) === false) {
        json(res, 403, { ok: false, error: '不受信任的访问来源' })
        return true
      }
      let conn = null
      try { conn = ctx.get('connection') || ctx.connection } catch {}
      const loopback = isLoopbackReq(req)
      const deny = (error) => {
        if (loopback) return false            // 本机回环：宁可放行，别让设置页整页废掉
        if (strict) { json(res, 503, { ok: false, error }); return true }
        return false
      }
      if (!conn) return deny('信任栅栏不可用，拒绝访问（fail-closed）')
      try {
        // 新版 DS：admit(request) → { rejection: 403 } | 认证结果对象
        if (typeof conn.admit === 'function') {
          const r = conn.admit(req)
          if (r && typeof r.rejection === 'number') {
            res.statusCode = r.rejection
            res.end()
            return true
          }
          return false
        }
        // 旧版 DS
        if (typeof conn.requestRejection === 'function') {
          const code = conn.requestRejection(req)
          if (code === undefined || code === null || code === false) return false
          res.statusCode = typeof code === 'number' ? code : 403
          res.end()
          return true
        }
        return deny('信任栅栏 API 不匹配，拒绝访问（fail-closed）')
      } catch (e) {
        if (loopback) {
          if (!rejected.warned) {
            rejected.warned = true
            console.warn('[bili-whale] 信任栅栏调用异常，已对回环请求放行：', String(e?.message ?? e))
          }
          return false
        }
        if (strict) { json(res, 503, { ok: false, error: '信任栅栏异常，拒绝访问（fail-closed）' }); return true }
        return false
      }
    }

    const disposers = []
    function route(kind, pathname, handler) {
      disposers.push(ctx.webServer.register({
        kind,
        path: pathname,
        handler: async (req, res) => {
          if (rejected(req, res)) return
          try { await handler(req, res) } catch (err) {
            try { json(res, 500, { ok: false, error: String(err?.message ?? err) }) } catch {}
          }
        },
      }))
    }

    // 旧的独立设置页已下线（2026-10-18）：DSH 的信任栅栏不认插件路径，这个页面在浏览器里永远 403 ✗
    // 设置页唯一的入口是「设置 → 刷视频」（lib/client.js）。旧的 lib/settings.html 已删除（2026-10-22）✓
    // 需要本地直开时：把该文件拷到桌面双击（它的 API 调用会被栅栏拒，只作静态预览 ✓）

    // 写设置：浅合并，但**只接受已知的顶层字段** ✓（2026-10-18 加白名单，兑现这句注释 ✗ 原来是什么都收）
    // P0-2（Kimi 评审 #2）：读和写**合成一个 handler**（原来同一路径注册两次，
    //   宿主若是"首个匹配即终止"，后注册的 POST 永远收不到请求 ✗）
    route('exact', '/dsh-bili/api/settings', async (req, res) => {
      if (req.method === 'GET') { json(res, 200, { ok: true, config: readConfig(), credentials: credState(), configPath: CFG_FILE }); return }
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      const body = JSON.parse(await readBody(req) || '{}')
      const cur = readConfig()
      delete cur.__hasUserFile
      // ⚠️ 2026-10-18 修的 bug：客户端发的是**配置本身**，这里却只认 `body.config` ✗
      //   → merge(cur, {}) = 什么都没改 → "保存成功"但值没变（主人实测就是这个 ✗）
      //   现在两种都收：{ config: {...} } 或直接 {...}
      const incoming = (body && typeof body.config === 'object' && body.config) || body || {}
      // 顶层白名单：只合并认识的键（防止被塞任意字段 ✓）
      // 2026-10-21 修（审查 #4）：原来白名单漏了 diary ✗ → 设置页「推送日记摘要」存不进去
      const KNOWN = new Set(['persona', 'preferences', 'notify', 'aliases', 'owner', 'self', 'quota', 'share', 'listen', 'diary', 'night', 'toolsPath', 'home', 'risk', 'sessionRotateDays', 'personaOncePerSession', 'douyin', 'vision', 'replyWindowHours'])
      const filtered = {}
      for (const [k, v] of Object.entries(incoming)) if (KNOWN.has(k)) filtered[k] = v
      const next = merge(cur, filtered)
      const rotateDays = Number(next.sessionRotateDays)
      if (!Number.isFinite(rotateDays) || rotateDays < 0 || rotateDays > 365 || typeof next.personaOncePerSession !== 'boolean') {
        json(res, 400, { ok: false, error: '会话轮换天数须为 0–365；人设去重须为布尔值' }); return
      }
      next.sessionRotateDays = rotateDays
      // 基本的范围校验（别让设置页把东西写成负数/离谱值）
      const n = next.night
      n.allDay = n.allDay === true     // 2026-12-23：全天在线开关，只认 true
      // 开了全天在线就不需要窗口（保存前窗口可能被清空）；没开会话仍然要求至少一个窗口
      if (!n.allDay) {
        if (!Array.isArray(n.windows) || !n.windows.length) { json(res, 400, { ok: false, error: '至少要有一个作息窗口' }); return }
      } else if (!Array.isArray(n.windows)) n.windows = []
      n.maxWakesPerDay = Math.min(12, Math.max(0, Number(n.maxWakesPerDay ?? 0) || 0))   // 12 = 与 whale-night 的上限一致 ✓
      n.skipChance = Math.min(0.95, Math.max(0, Number(n.skipChance) || 0))
      n.minGapMin = Number.isFinite(Number(n.minGapMin)) ? Math.max(1, Number(n.minGapMin)) : 10
      n.maxVideos = Math.min(20, Math.max(1, Number(n.maxVideos) || 5))
      // P0-3（Kimi 评审 #3）：Number(0) || 3 === 3 → 用户取消勾选"分享"会被强行改回 3 ✗
      const sd = Number(next.quota.shareDaily)
      next.quota.shareDaily = Number.isFinite(sd) ? Math.min(20, Math.max(0, sd)) : 3
      // 2026-12-23：B 站评论回溯窗口（小时），0 = 不限
      if (next.listen) {
        const lk = Number(next.listen.commentLookbackHours)
        next.listen.commentLookbackHours = Number.isFinite(lk) ? Math.min(8760, Math.max(0, Math.round(lk))) : 24
        // 2026-12-24：读 B 站评论 —— 布尔，只认 false 为关
        next.listen.readComments = next.listen.readComments !== false
      }
      // 2026-12-23：B 站 + 抖音共用的回复时间窗（小时）。0 = 不限，上限一年防脏值
      {
        const win = Math.round(Number(next.replyWindowHours ?? cur?.replyWindowHours ?? 24))
        next.replyWindowHours = Number.isFinite(win) ? Math.min(8760, Math.max(0, win)) : 24
      }
      // 2026-12-23 主人要求：抖音分区不再压上限 —— 填多少就是多少。
      // 只保留最基本的清洗：整数、不是负数、不是 NaN，别把脏值写进配置。
      // 唯一的例外是 nightFrom/nightTo，那是「几点」本身的含义（0–23 / 0–24），不是压制。
      const clampInt = (v, d = 0) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 ? n : d }
      const dy = next.douyin || (next.douyin = {})
      dy.readComments = dy.readComments !== false
      dy.dailyMax = clampInt(dy.dailyMax ?? 5, 5)
      dy.gapMinutes = Math.max(1, clampInt(dy.gapMinutes ?? 10, 10))
      dy.feedPages = Math.max(1, clampInt(dy.feedPages ?? 2, 2))
      dy.frameCount = clampInt(dy.frameCount ?? 0, 0)
      dy.frameIntervalMs = Math.max(100, clampInt(dy.frameIntervalMs ?? 1800, 1800))
      dy.gridVision = dy.gridVision === 'self' ? 'self' : 'api'
      const dys = dy.schedule || (dy.schedule = {})
      dys.enabled = dys.enabled !== false
      dys.dailyMax = clampInt(dys.dailyMax ?? 2, 2)
      dys.minGapMin = Math.max(1, clampInt(dys.minGapMin ?? 180, 180))
      dy.nightFrom = Math.min(23, Math.max(0, clampInt(dy.nightFrom ?? 1, 1)))
      dy.nightTo = Math.min(24, Math.max(0, clampInt(dy.nightTo ?? 6, 6)))
      dy.mode = dy.mode === 'auto' ? 'auto' : 'draft'
      // 2026-12-23：留言回溯窗口（小时）。0 = 不限；上限一年，防脏值
      dy.replyLookbackHours = Math.min(8760, Math.max(0, Math.round(Number(dy.replyLookbackHours ?? 24)) || 0))
      dy.enabled = dy.enabled !== false
      dy.nightOff = dy.nightOff !== false
      // 2026-12-22：视觉引擎校验。前端回传的 apiKey 是 "***" 掩码时，保留磁盘上的真 key，绝不覆盖。
      const vs = next.vision || (next.vision = {})
      vs.enabled = vs.enabled !== false
      vs.concurrency = Math.min(8, Math.max(1, Math.round(Number(vs.concurrency ?? 3) || 3)))
      vs.maxOutputTokens = Math.min(4000, Math.max(200, Math.round(Number(vs.maxOutputTokens ?? 1200) || 1200)))
      vs.timeoutMs = Math.min(180000, Math.max(10000, Math.round(Number(vs.timeoutMs ?? 60000) || 60000)))
      const oldEngines = Array.isArray(cur?.vision?.engines) ? cur.vision.engines : []
      if (Array.isArray(vs.engines)) {
        vs.engines = vs.engines.slice(0, 8).map((e) => {
          const name = String(e?.name || '').slice(0, 24)
          const old = oldEngines.find((o) => o?.name === name)
          const rawKey = typeof e?.apiKey === 'string' ? e.apiKey.trim() : ''
          const apiKey = !rawKey || rawKey === '***' ? (old?.apiKey || '') : rawKey
          return {
            name,
            kind: ['openai', 'anthropic', 'gemini'].includes(e?.kind) ? e.kind : 'openai',
            baseUrl: String(e?.baseUrl || '').trim(),
            apiKey,
            model: String(e?.model || '').trim(),
            enabled: e?.enabled !== false,
          }
        })
      } else {
        vs.engines = oldEngines
      }
      writeConfig(next)
      // 改完立刻生效 ✓（主人 2026-10-18 要求）：清掉旧计划，让生物钟按新配置重算
      const schedulingChanged = ['windows', 'skipChance', 'maxVideos', 'minGapMin'].some(key => JSON.stringify(cur.night?.[key]) !== JSON.stringify(next.night?.[key]))
      try { sched?.invalidate(schedulingChanged) } catch {}
      json(res, 200, { ok: true, config: next, warn: next.quota.shareDaily > 3 ? '分享条数 >3：看起来会像刷量，平台可能限流/封号' : null })
    })

    // Both login paths verify first and share one serialized, atomic credential writer.
    const credentialStore = createCredentialStore({
      file: CRED_FILE,
      pending: path.join(HOME, '.bili-ai', 'pending-replies.json'),
      verify: verifyAccount,
    })
    const saveLogin = async (credentials, options) => {
      const account = await credentialStore.save(credentials, options)
      try {
        const current = readConfig()
        delete current.__hasUserFile
        writeConfig({ ...current, self: account })
      } catch {
        // Credentials are already committed. Report success plus the secondary metadata warning.
        return { ...account, warn: '登录态已保存，但账号显示信息未更新；请重新读取或检查配置权限。' }
      }
      return account
    }
    const qrAuth = new QrAuth({ save: saveLogin })
    ctx.effect(() => () => qrAuth.dispose())
    const authRoute = (name, action) => route('exact', '/dsh-bili/api/auth/qr/' + name, async (req, res) => {
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      try {
        const body = JSON.parse(await readBody(req) || '{}')
        const result = await action(body)
        json(res, 200, { ok: true, ...result })
      } catch (error) {
        json(res, error instanceof AuthError ? 400 : 503, {
          ok: false, error: error instanceof AuthError ? error.message : '登录操作失败，请稍后重试。',
        })
      }
    })
    authRoute('start', () => qrAuth.start())
    authRoute('poll', body => qrAuth.poll(String(body.id ?? '')))
    authRoute('cancel', body => qrAuth.cancel(String(body.id ?? '')))

    // Keep the original manual endpoint and paste formats as a fallback.
    route('exact', '/dsh-bili/api/cookie', async (req, res) => {
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      try {
        const body = JSON.parse(await readBody(req) || '{}')
        const credentials = parseManualCookie(body)
        qrAuth.cancel()
        const account = await saveLogin(credentials)
        json(res, 200, { ok: true, self: { mid: account.mid, name: account.name },
          detail: '已登录：' + account.name + '（mid ' + account.mid + '）', warn: account.warn ?? null })
      } catch (error) {
        json(res, 400, { ok: false, error: error instanceof AuthError ? error.message : '登录未保存，请检查输入后重试。' })
      }
    })

    // ── 她专属的人设（2026-10-21 主人要的）：只影响她，不影响别的会话 ✓ ──────────
    //   存在 ~/.bili-ai/persona.md → 换机器时连 .bili-ai 一起拷就带着走 ✓
    const PERSONA_FILE = path.join(HOME, '.bili-ai', 'persona.md')
    route('exact', '/dsh-bili/api/persona', async (req, res) => {
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method === 'GET') {
        let text = ''
        try { text = fs.readFileSync(PERSONA_FILE, 'utf8') } catch {}
        let updatedAt = null
        try { updatedAt = fs.statSync(PERSONA_FILE).mtime.toISOString() } catch {}
        // 2026-12-23：把记忆库里那张人设卡一并报上去 —— 她真正用的是它，这个文件只是兜底
        let memory = null
        try {
          const mt = memoryPersonaText()
          if (mt) memory = { chars: [...mt].length, head: mt.slice(0, 120) }
        } catch {}
        // 2026-12-23：当前实际生效的是哪一档（memory / memory-global / file / small / small-custom）
        let active = null
        try {
          const rp = resolvePersona(path.join(DSH_HOME, 'bili-whale.config.json'))
          active = { source: rp.source, chars: rp.chars, head: String(rp.text || '').slice(0, 120) }
        } catch {}
        json(res, 200, { ok: true, text, bytes: Buffer.byteLength(text, 'utf8'), updatedAt, memory, active })
        return
      }
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      const b = JSON.parse(await readBody(req) || '{}')
      const text = String(b.text ?? '')
      if (text.length > 20000) { json(res, 400, { ok: false, error: '太长（上限 20000 字），人设不用写论文 ✗' }); return }
      try {
        fs.mkdirSync(path.dirname(PERSONA_FILE), { recursive: true })
        fs.writeFileSync(PERSONA_FILE, text, 'utf8')
        try { fs.chmodSync(PERSONA_FILE, 0o600) } catch {}
      } catch (e) { json(res, 500, { ok: false, error: '写入失败：' + String(e?.message ?? e).slice(0, 120) }); return }
      const bytes = Buffer.byteLength(text, 'utf8')
      json(res, 200, {
        ok: true,
        bytes,
        detail: text.trim()
          ? '✓ 已注入（' + bytes + ' 字节）—— 从下一次唤醒开始生效 ✓'
          : '✓ 已清空 —— 她回到只有「设置里的人设」那几行 ✓',
      })
    })

    // 2026-12-23：按 UID 查 B 站昵称（设置页「主人 mid」旁边那个「按 UID 查昵称」按钮）
    //   走公开名片接口：不用登录、不碰 cookie，失败了把原因原样回给设置页
    route('exact', '/dsh-bili/api/lookup/bili', async (req, res) => {
      const u = new URL(String(req.url || '/'), 'http://127.0.0.1')
      const mid = String(u.searchParams.get('mid') || '').trim()
      if (!/^\d{1,20}$/.test(mid)) { json(res, 400, { ok: false, error: 'UID 只能填数字（B 站个人主页 space.bilibili.com/ 后面那串）' }); return }
      try {
        const r = await globalThis.fetch('https://api.bilibili.com/x/web-interface/card?mid=' + mid, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Referer: 'https://www.bilibili.com/',
          },
          signal: AbortSignal.timeout(12000),
        })
        const j = await r.json()
        if (j?.code !== 0 || !j?.data?.card?.name) {
          json(res, 200, { ok: false, error: `B 站返回 code=${j?.code ?? '?'}：${j?.message || '查不到这个 UID'}` }); return
        }
        json(res, 200, { ok: true, mid, name: String(j.data.card.name), face: String(j.data.card.face || '') })
      } catch (e) {
        json(res, 200, { ok: false, error: '查询失败：' + String(e?.message ?? e).slice(0, 120) })
      }
    })

    // 依赖体检：跑 bili.mjs deps --json
    route('exact', '/dsh-bili/api/deps', async (req, res) => {
      const cfg = readConfig()
      // 工具位置（2026-10-18 收敛为两个候选 ✗ 去掉"作者机器"路径）：
      //   ① 设置里的 toolsPath  ② <插件根>/tools/bili.mjs（发布版自带 ✓）
      const tools = cfg.toolsPath || path.join(HERE, "..", "tools", "bili.mjs")
      if (!fs.existsSync(tools)) {
        json(res, 200, { ok: false, error: `找不到 bili.mjs：${tools}（在设置里填「工具目录」）`, items: [], scheduler: SCHED_STATUS })
        return
      }
      execNode([tools, 'deps', '--json'], { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        try {
          const parsed = JSON.parse(String(stdout || '{}'))
          // 2026-10-19：顺手把"她自己是谁"从 cookie 体检里抠出来写回配置 ✓
          //   以前 self.mid / self.name 只有默认值、没人写 → 设置页永远空 ✗
          let selfNow = null
          try {
            const ck = (parsed.items ?? []).find((it) => it.name === 'B站 cookie')
            const m = String(ck?.detail ?? '').match(/已登录：(.+?)（mid (\d+)）/)
            if (m) {
              selfNow = { name: m[1], mid: m[2] }
              const cur = readConfig()
              if (String(cur.self?.mid ?? '') !== selfNow.mid || String(cur.self?.name ?? '') !== selfNow.name) writeConfig({ ...cur, self: selfNow })
            }
          } catch {}
          // 2026-10-20：把"跑没跑过启动测试"一起返回 —— 设置页用它决定要不要显示首次安装横幅
          let selftestPassed = false
          try {
            selftestPassed = fs.existsSync(path.join(HOME, ".bili-ai", "selftest-passed.json"))
          } catch {}
          json(res, 200, { ok: !!parsed.ok, items: parsed.items ?? [], node: parsed.node, self: selfNow, selftestPassed, scheduler: SCHED_STATUS })
        } catch {
          json(res, 200, { ok: false, error: String(stderr || err?.message || 'deps 跑失败').slice(0, 300), items: [] })
        }
      })
    })

    // ── 待审回复（2026-10-18 主人选 B 档：**发前审核**）──────────────────────────
    //   她的回复先进 pending-replies.json → 主人在「设置 → 刷视频 → 待审核」里点发才发 ✓
    const PENDING = path.join(HOME, '.bili-ai', 'pending-replies.json')
    route('exact', '/dsh-bili/api/pending', async (req, res) => {
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      let items = []
      try { items = JSON.parse(fs.readFileSync(PENDING, 'utf8')).items ?? [] } catch {}
      json(res, 200, { ok: true, items })
    })
    route('exact', '/dsh-bili/api/pending/reject', async (req, res) => {
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      const b = JSON.parse(await readBody(req) || '{}')
      const id = String(b.id ?? '')
      if (!id) { json(res, 400, { ok: false, error: '需要 id' }); return }
      execNode([resolveBiliMjs(), 'reply-draft', 'drop', id], { timeout: 20000, windowsHide: true }, (err, stdout) => {
        // 否掉也是一种反馈 → 记事件流（她下次能学到"这种不要" ✓）
        // ⚠️ 只有真的删掉了才记 ✗ —— 以前连点几次会重复记三条（2026-10-18 修 ✓）
        if (!err) {
          try {
            fs.appendFileSync(path.join(DSH_HOME, 'whale-log.jsonl'),
              JSON.stringify({ at: new Date().toISOString(), kind: 'reply-rejected', target: null, note: `主人否掉了草稿 ${id}${b.reason ? '：' + String(b.reason).slice(0, 80) : ''}` }) + '\n')
          } catch {}
        }
        json(res, 200, { ok: !err, out: String(stdout ?? '').slice(0, 300) })
      })
    })
    route('exact', '/dsh-bili/api/pending/approve', async (req, res) => {
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      const b = JSON.parse(await readBody(req) || '{}')
      const id = String(b.id ?? '')
      if (!id) { json(res, 400, { ok: false, error: '需要 id' }); return }
      const bili = resolveBiliMjs()
      // 2026-10-21 修（审查 P1-2）：下面回调里用了 cfg.listen，但本作用域【没有 cfg】✗
      //   → ReferenceError，而草稿已被 take 掉 → 静默丢失 ✗
      let cfgNow = {}
      try { cfgNow = readConfig() } catch {}
      // ① 从队列取出（取不到 = 已经发过/删过 ✓）
      execNode([bili, 'reply-draft', 'take', id], { timeout: 20000, windowsHide: true }, (err, stdout) => {
        let item = null
        try { item = JSON.parse(String(stdout ?? '')) } catch {}
        if (!item) { json(res, 400, { ok: false, error: '队列里没有这条（可能已经发过）' }); return }
        // ② 真发（--auto → 自动报备 ✓；--once-per-person → 判重 ✓）
        const args = ['comment', '--oid', item.oid, '--root', item.root, '--parent', item.parent,
          '--message', item.message, '--auto', ...(cfgNow.listen?.oncePerPerson !== false ? ['--once-per-person'] : []), '--go']
        if (item.bvid) args.push('--bvid', item.bvid)
        execNode([bili, ...args], { timeout: 360000, windowsHide: true }, (e2, out2, err2) => {
          const text = String(out2 ?? '')
          const ok = !e2 && /code=0/.test(text)
          const rpid = (text.match(/rpid=(\d+)/) ?? [])[1] ?? null
          try {
            fs.appendFileSync(path.join(DSH_HOME, 'whale-log.jsonl'),
              JSON.stringify({ at: new Date().toISOString(), kind: ok ? 'reply-sent' : 'reply-failed', target: item.who || item.parent, note: `${ok ? '主人批准并发出' : '发送失败'} · ${String(item.message).slice(0, 60)}` }) + '\n')
          } catch {}
          // 2026-10-21：发送失败 → 草稿放回队列，别悄悄丢掉 ✗
          if (!ok) {
            try {
              const back = ['reply-draft', 'add', '--oid', item.oid, '--message', item.message]
              if (item.bvid) back.push('--bvid', item.bvid)
              if (item.root) back.push('--root', item.root)
              if (item.parent) back.push('--parent', item.parent)
              if (item.who) back.push('--who', item.who)
              if (item.src) back.push('--src', item.src)
              execNode([bili, ...back], { timeout: 20000, windowsHide: true }, () => {})
              console.error('[pending/approve] 发送失败，草稿已放回队列：' + id)
            } catch (e) { console.error('[pending/approve] 放回草稿也失败：' + e.message) }
          }
          json(res, 200, { ok, rpid, out: text.slice(-600), err: String(err2 ?? '').slice(0, 400) })
        })
      })
    })

    // 「发条测试」：真的跑一次 notify.mjs --test，把结果原样返回（配错了当场能看见 ✓）
    // 2026-10-18 主人要求：必须有这个按钮，不然配错了不知道 ✗
    route('exact', '/dsh-bili/api/notify-test', async (req, res) => {
      if (!isTrustedReq(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      const cfg = readConfig()
      const tools = cfg.toolsPath || path.join(HERE, "..", "tools", "bili.mjs")
      const notifyMjs = path.join(path.dirname(tools), 'commands', 'notify.mjs')
      if (!fs.existsSync(notifyMjs)) { json(res, 200, { ok: false, error: `找不到 notify.mjs：${notifyMjs}` }); return }
      execNode([notifyMjs, '--test'], { timeout: 330_000, windowsHide: true }, (err, stdout, stderr) => {
        json(res, 200, {
          ok: !err,
          out: String(stdout ?? '').slice(0, 800),
          err: String(stderr ?? '').slice(0, 800),
          type: cfg.notify?.type ?? 'none',
        })
      })
    })

    // 状态（只读）：今天分享了几条 / 今天的作息计划 / 判重账本里记了几个人
    route('exact', '/dsh-bili/api/status', async (req, res) => {
      const localHome = HOME
      const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null } }
      const quota = readJson(path.join(localHome, '.bili-ai', 'quota.json')) ?? { log: [] }
      const today = new Date().toLocaleDateString('sv-SE')
      const todays = (quota.log ?? []).filter((x) => new Date(x.at).toLocaleDateString('sv-SE') === today)
      const night = readJson(path.join(DSH_HOME, 'whale-night.json'))
      const replied = readJson(path.join(localHome, '.bili-ai', 'replied.json'))
      json(res, 200, {
        ok: true, today,
        shares: todays.filter((x) => x.share).length,
        sharesMax: readConfig().quota?.shareDaily ?? 3,
        commentsToday: todays.length,
        repliedPeople: Object.keys(replied?.byUid ?? {}).length,
        plan: night ? { date: night.date, action: night.action, atText: night.atText ?? null, wakes: Number(night.wakes ?? 0), windows: night.usedWindows ?? [] } : null,
      })
    })

    // ── 抖音通道状态（2026-12-22）：设置页「抖音」分区用它显示今日已评 / 剩余 / 当前模式
    route('exact', '/dsh-bili/api/douyin', async (req, res) => {
      if (req.method !== 'GET') { json(res, 405, { ok: false }); return }
      try {
        const q = douyinSummary()
        const L = douyinLimits()
        let loggedIn = null
        try {
          const probe = path.join(DSH_HOME, 'douyin-chrome', 'Default', 'Cookies')
          loggedIn = fs.existsSync(probe)
        } catch {}
        json(res, 200, {
          ok: true,
          quota: q,
          limits: L,
          profile: path.join(DSH_HOME, 'douyin-chrome'),
          port: Number(process.env.WHALE_FEED_CDP_PORT || 9366),
          hasProfile: loggedIn,
        })
      } catch (e) {
        json(res, 500, { ok: false, error: String(e?.message ?? e) })
      }
    })

    // ── 抖音：打开专用浏览器窗口（第一次在里面扫码登录，以后就记住了）
    route('exact', '/dsh-bili/api/douyin/launch', async (req, res) => {
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return }
      try {
        const { ensureBrowser, openOrFind } = await import('./douyin/cdp.js')
        await ensureBrowser()
        await openOrFind('https://www.douyin.com/')
        json(res, 200, { ok: true, message: '抖音窗口已打开。在里面扫码登录一次，插件以后就一直用这个窗口。' })
      } catch (e) {
        json(res, 500, { ok: false, error: String(e?.message ?? e) })
      }
    })

    // ── 自主生物钟（2026-10-18）：插件自己 tick，到点自己叫醒她（不靠对话框 ✓）────────
    let sched = null
    // 2026-10-21 修（Issue #8-3）：时钟起不来时以前只 console.warn ✗
    //   用户在设置页看不出「它永远不会醒」→ 现在把状态记下来，/deps 带出去 ✓
    try {
      sched = startScheduler(ctx, {
        dshHome: DSH_HOME,
        biliMjs: resolveBiliMjs(),
        cwd: resolveWorkDir(readConfig().home, WORK_DIR),
        sessionId: 'bili-whale',
        log: (m) => { try { console.log(m) } catch {} },
      })
      SCHED_STATUS = { ok: true, reason: '已启动（每 60 秒 tick）', at: new Date().toISOString() }
    } catch (e) {
      SCHED_STATUS = { ok: false, reason: String(e?.message ?? e).slice(0, 300), at: new Date().toISOString() }
      try { console.warn('[bili-whale] 生物钟启动失败：' + e.message) } catch {}
    }

    ctx.effect(() => () => {
      try { sched?.stop() } catch {}
      for (const d of disposers) { try { d() } catch {} }
    })

    try {
      console.log(`[bili-whale] 设置页已挂载：/dsh-bili/ · 配置 ${CFG_FILE}`)
    } catch {}

    // ── 抖音通道（2026-12-22 并入）──────────────────────────────────────
    // 养鱼原本只管 B 站；抖音这 6 个工具用真实 Edge（专属 profile ~/.dsh/douyin-chrome，
    // 调试端口 9366）+ CDP 操作页面，不碰抖音的接口签名，也不读账号密码。
    // 单独 try/catch：抖音挂了不能连带把 B 站那条腿一起弄死。
    try {
      registerDouyin(ctx)
      try { console.log('[whale-cj] 抖音通道已挂载（6 个工具）') } catch {}
      // 视觉通道：把 modlens 里已配好的 key 搬到本插件配置（只搬一次，之后以本插件配置为准）
      try {
        seedVisionConfig()
        const usable = usableEngines(readVisionConfig())
        try {
          console.log(usable.length
            ? `[whale-cj] 视觉通道就绪：${usable.map((e) => `${e.name}(${e.model})`).join(' / ')}`
            : '[whale-cj] 视觉通道没有可用引擎（设置页「抖音 → 视觉引擎」里填 key 后才有画面能力）')
        } catch {}
      } catch (e) {
        try { console.warn('[whale-cj] 视觉通道初始化失败：' + (e?.message ?? e)) } catch {}
      }
    } catch (e) {
      try { console.warn('[whale-cj] 抖音通道启动失败：' + (e?.message ?? e)) } catch {}
    }
  },
}
