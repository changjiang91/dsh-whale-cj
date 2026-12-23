// 内置视觉通道（2026-12-22）
//
// 为什么要有这个文件：
//   DeepSeek 主模型是纯文本，看不见画面。原来的做法是抽帧后让模型去调外部插件
//   modlens 的 modlens_read_image —— 多一层接力、会被它的输出长度截断、还只能串行。
//   这里把「把画面读成文字」这件事直接做进插件：多引擎自动降级 + 多帧并发。
//
// 支持的引擎类型（kind）：
//   openai    —— OpenAI 兼容接口：智谱 bigmodel、OpenAI 官方、DeepSeek、各类中转
//   anthropic —— Claude 官方 messages 接口
//   gemini    —— Google Gemini generateContent 接口
//
// 安全说明：apiKey 存在 ~/.dsh/bili-whale.config.json 里，明文。本机单人使用可接受，
//   但该文件不要上传、不要外发。保存设置时前端回传的掩码 "***" 会被原值替换，不会覆盖掉真 key。
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OCR_SCRIPT = path.join(HERE, 'ocr-windows.ps1')

const CFG_PATH = path.join(os.homedir(), '.dsh', 'bili-whale.config.json')
const MODLENS_CFG = path.join(os.homedir(), '.modlens', 'config.json')

// 让视觉模型说人话：只描述真看到的，别按套路编。
export const IMAGE_PROMPT = [
  '这是从一条短视频里截下的一帧画面。请用中文回答三件事：',
  '1. 画面里在发生什么：谁、在哪、在做什么，具体到动作和场面；',
  '2. 画面上出现的文字：尤其画面底部那行字幕，一个字都不要漏、不要改写；标题、贴纸、评论气泡里的字也照抄；完全没有就写「无」；',
  '3. 一句话判断：这是什么类型的内容，情绪或信息点是什么。',
  '只描述你真正看到的，不要按常见套路补充。总字数控制在 200 字以内。',
].join('\n')

// 九宫格提示词（2026-12-23）：一条视频抽的 N 帧被 ffmpeg 拼成一张图后用的
//   好处：一次请求就让模型看到整条片子的时间线，能说清"从第1格到第9格发生了什么变化"，
//   而逐帧看图时模型压根不知道前后有没有关系。
export const GRID_PROMPT = [
  '这张图是同一条短视频按时间顺序抽出的多帧，拼成网格（从左到右、从上到下依次推进）。',
  '请当成你已经连续看完了这条视频，用中文回答：',
  '1. 逐格说画面：每格换一行，行首写「第N格：」，说清谁、在哪、在做什么，以及这一格画面上的文字（尤其底部字幕，照抄，别改写）。',
  '2. 整体在讲什么：这条视频的内容和意思。',
  '3. 前后有什么变化：动作怎么推进的、镜头或场景在哪格切了、字幕或情绪怎么走的，转折在第几格。',
  '只写你真正看到的，看不出来就写「看不出」，不要按常见套路补充。总共不超过 600 字。',
].join('\n')

export const DEFAULT_ENGINES = [
  {
    name: '智谱',
    kind: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: '',
    model: 'glm-4.5v',
    enabled: true,
  },
  {
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    enabled: true,
  },
  {
    name: 'Gemini',
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: '',
    model: 'gemini-2.0-flash',
    enabled: true,
  },
  {
    name: 'Claude',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: '',
    model: 'claude-3-5-sonnet-latest',
    enabled: true,
  },
]

export const VISION_DEFAULTS = {
  enabled: true,
  engines: DEFAULT_ENGINES,
  concurrency: 3,
  maxOutputTokens: 2000,
  timeoutMs: 60000,
}

function readJson(p) {
  try {
    if (!existsSync(p)) return null
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

// 第一次启用时，把用户已经在 modlens 里配好的 key 搬过来，省得再填一遍。
// 只搬有 key 的引擎；不修改 modlens 的配置（只读）。
export function migrateFromModlens() {
  const m = readJson(MODLENS_CFG)
  if (!m || !m.providers) return []
  const out = []
  for (const [id, p] of Object.entries(m.providers)) {
    if (!p || !p.apiKey) continue
    const known = DEFAULT_ENGINES.find((e) => e.baseUrl === p.baseUrl)
    out.push({
      name: known?.name || id,
      kind: known?.kind || 'openai',
      baseUrl: p.baseUrl || '',
      apiKey: p.apiKey,
      model: p.model || known?.model || '',
      enabled: true,
    })
  }
  return out
}

// 首次启用时把迁移结果真正落到配置文件里，这样设置页能看到、能改 key。
export function seedVisionConfig() {
  const cfg = readJson(CFG_PATH) || {}
  const v = cfg.vision || {}
  if (Array.isArray(v.engines) && v.engines.length) return v
  const migrated = migrateFromModlens()
  const engines = migrated.length
    ? migrated.concat(DEFAULT_ENGINES.filter((d) => !migrated.some((x) => x.baseUrl === d.baseUrl)))
    : DEFAULT_ENGINES.map((e) => ({ ...e }))
  cfg.vision = { enabled: true, engines, concurrency: 3, maxOutputTokens: 2000, timeoutMs: 60000 }
  try {
    writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8')
  } catch {
    // 写不进去就算了，readVisionConfig 每次会自己迁移，功能不受影响
  }
  return cfg.vision
}

export function readVisionConfig() {
  const cfg = readJson(CFG_PATH) || {}
  const v = cfg.vision || {}
  let engines = Array.isArray(v.engines) && v.engines.length ? v.engines : null
  if (!engines) {
    const migrated = migrateFromModlens()
    engines = migrated.length
      ? migrated.concat(DEFAULT_ENGINES.filter((d) => !migrated.some((x) => x.baseUrl === d.baseUrl)))
      : DEFAULT_ENGINES.map((e) => ({ ...e }))
  }
  return {
    enabled: v.enabled !== false,
    engines,
    concurrency: Number(v.concurrency) > 0 ? Number(v.concurrency) : VISION_DEFAULTS.concurrency,
    maxOutputTokens: Number(v.maxOutputTokens) > 0 ? Number(v.maxOutputTokens) : VISION_DEFAULTS.maxOutputTokens,
    timeoutMs: Number(v.timeoutMs) > 0 ? Number(v.timeoutMs) : VISION_DEFAULTS.timeoutMs,
  }
}

// 哪些引擎现在真的能用（有 key、没被手关）
export function usableEngines(vc) {
  return (vc.engines || []).filter((e) => e.enabled !== false && e.apiKey && e.baseUrl && e.model)
}

// ---------- 三个协议适配 ----------

async function viaOpenAI(engine, vc, mime, b64, prompt = IMAGE_PROMPT) {
  const base = String(engine.baseUrl).replace(/\/+$/, '')
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
  const body = {
    model: engine.model,
    max_tokens: vc.maxOutputTokens,
    temperature: 0.2,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } },
        ],
      },
    ],
  }
  // 智谱 GLM 的「思考」也算进 max_tokens，会把正文挤成空字符串。默认关掉，省时间也省 token。
  // 不认这个参数的厂商会回 400，下面自动去掉再试一次。
  if (engine.disableThinking !== false) body.thinking = { type: 'disabled' }

  const post = () =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${engine.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(vc.timeoutMs),
    })

  let r = await post()
  if (r.status === 400 || r.status === 422) {
    // 两种常见拒绝：①这个模型始终思考，只认 low/high/max；②max_tokens 超了它的上限。
    // 都只修一次，修完再发；还失败就把真实报错抛出去，别吞。
    const txt = await r.clone().text().catch(() => '')
    let fixed = false
    if (body.thinking) {
      if (/始终思考|不支持关闭/.test(txt)) {
        body.thinking = { type: 'low' }
        fixed = true
      } else if (!/max_tokens/.test(txt)) {
        delete body.thinking
        fixed = true
      }
    }
    const cap = txt.match(/\[1,\s*(\d+)\]/)
    if (cap && body.max_tokens > Number(cap[1])) {
      body.max_tokens = Number(cap[1])
      fixed = true
    }
    if (fixed) r = await post()
  }
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)
  const j = await r.json()
  const choice = j?.choices?.[0]
  const t = choice?.message?.content
  if (t && String(t).trim()) return String(t).trim()
  // 正文空但思考里有东西：说明预算被思考吃光了，把思考当兜底（总比什么都没有强）
  if (choice?.message?.reasoning_content && choice?.finish_reason === 'stop') {
    return String(choice.message.reasoning_content).trim()
  }
  throw new Error(`返回里没有文字（finish_reason=${choice?.finish_reason}，可能 max_tokens 被思考吃光）`)
}

async function viaAnthropic(engine, vc, mime, b64, prompt = IMAGE_PROMPT) {
  const base = String(engine.baseUrl).replace(/\/+$/, '')
  const url = base.endsWith('/messages') ? base : `${base}/messages`
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': engine.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: engine.model,
      max_tokens: vc.maxOutputTokens,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } },
            { type: 'text', text: prompt },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(vc.timeoutMs),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)
  const j = await r.json()
  const t = (j?.content || []).map((c) => c.text).filter(Boolean).join('\n')
  if (!t) throw new Error('返回里没有文字')
  return String(t).trim()
}

async function viaGemini(engine, vc, mime, b64, prompt = IMAGE_PROMPT) {
  const base = String(engine.baseUrl).replace(/\/+$/, '')
  const url = `${base}/models/${engine.model}:generateContent?key=${encodeURIComponent(engine.apiKey)}`
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: b64 } }] }],
      generationConfig: { maxOutputTokens: vc.maxOutputTokens, temperature: 0.2 },
    }),
    signal: AbortSignal.timeout(vc.timeoutMs),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)
  const j = await r.json()
  const t = (j?.candidates?.[0]?.content?.parts || []).map((p) => p.text).filter(Boolean).join('\n')
  if (!t) throw new Error('返回里没有文字')
  return String(t).trim()
}

const ADAPTERS = { openai: viaOpenAI, anthropic: viaAnthropic, gemini: viaGemini }

// ---------- 并发 + 降级 ----------

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let cursor = 0
  const n = Math.max(1, Math.min(limit, items.length))
  const workers = Array.from({ length: n }, async () => {
    while (cursor < items.length) {
      const i = cursor
      cursor += 1
      out[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return out
}

async function describeOne(file, engines, vc, prompt = IMAGE_PROMPT) {
  const t0 = Date.now()
  let buf
  try {
    buf = readFileSync(file)
  } catch (e) {
    return { file, ok: false, error: `读不到文件：${e.message}` }
  }
  const isJpg = /\.jpe?g$/i.test(file)
  const mime = isJpg ? 'image/jpeg' : 'image/png'
  const b64 = buf.toString('base64')
  const errors = []
  for (const engine of engines) {
    const fn = ADAPTERS[engine.kind] || viaOpenAI
    try {
      const text = await fn(engine, vc, mime, b64, prompt)
      return { file, ok: true, text, engine: engine.name, ms: Date.now() - t0 }
    } catch (e) {
      errors.push(`${engine.name}: ${e.message}`)
    }
  }
  return { file, ok: false, error: errors.join(' | '), ms: Date.now() - t0 }
}

/**
 * 把一批截图并发交给视觉模型读。
 * @returns {{ok:boolean, engineNames:string[], scenes:{file:string,text:string,engine:string,ms:number}[], failed:{file:string,error:string}[], ms:number, note:string}}
 */
export async function describeFrames(files, opts = {}) {
  const t0 = Date.now()
  const vc = opts.config || readVisionConfig()
  if (!vc.enabled) return { ok: false, engineNames: [], scenes: [], failed: [], ms: 0, note: '视觉通道已在设置里关掉' }
  const engines = usableEngines(vc)
  if (!engines.length) {
    return {
      ok: false,
      engineNames: [],
      scenes: [],
      failed: [],
      ms: 0,
      note: '没有可用的视觉引擎：设置页「抖音 → 视觉引擎」里至少要有一个填了 key 的引擎',
    }
  }
  const raw = (files || []).filter(Boolean)
  if (!raw.length) return { ok: true, engineNames: engines.map((e) => e.name), scenes: [], failed: [], ms: 0, note: '' }
  const times = Array.isArray(opts.times) ? opts.times : []
  const items = raw.map((f, i) => ({ file: f, at: Number(times[i]) || 0 }))
  const list = items.map((x) => x.file)

  const limit = Math.max(1, Math.min(8, Number(opts.concurrency) || vc.concurrency || 3))
  const prompt = typeof opts.prompt === 'string' && opts.prompt.trim() ? opts.prompt : IMAGE_PROMPT
  const results = await mapLimit(list, limit, (f) => describeOne(f, engines, vc, prompt))
  const atOf = (f) => (items.find((x) => x.file === f) || {}).at || 0
  const scenes = results.filter((r) => r.ok).map((r) => ({ file: r.file, at: atOf(r.file), text: r.text, engine: r.engine, ms: r.ms }))
  const failed = results.filter((r) => !r.ok).map((r) => ({ file: r.file, error: r.error }))
  return {
    ok: scenes.length > 0,
    engineNames: engines.map((e) => e.name),
    scenes,
    failed,
    ms: Date.now() - t0,
    note: scenes.length ? '' : `全部引擎都没读成：${failed.map((f) => f.error).join(' | ').slice(0, 300)}`,
  }
}

/**
 * 网格描述的清洗：和 tidySceneText 唯一的区别是**保留换行**。
 * 网格描述是按「第N格：」一段段的，压成一行就全糊了 —— 这个必须分行才看得懂。
 */
export function tidyGridText(s) {
  return String(s || '')
    .replace(/\*\*/g, '')
    // 「1. 逐格说画面：」这一整行标题要拿掉（模型几乎每次都会加），但不能误伤「第1格：」
    .replace(/^\s*\d+\s*[.、．)]\s*逐格(说)?画面[：:]\s*$/gm, '')
    .replace(/^\s*\d+\s*[.、．)]\s*逐格(说)?画面[：:]\s*/gm, '')
    .replace(/^\s*逐格(说)?画面[：:]\s*/gm, '')
    .replace(/^\s*[-*•·]\s*/gm, '')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 把网格描述里「第N格：…」拆回一条条带时间点的画面记录。
 * 为什么需要：网格描述是整段文字，但时间轴（timeline）要的是「第几秒在发生什么」。
 * 每格的时间点 = 抽帧时记下的 times[N-1]，所以拆出来就能和声音对齐。
 */
export function splitGridLines(text, times = []) {
  const out = []
  for (const raw of String(text || '').split('\n')) {
    const m = raw.trim().match(/^第\s*(\d+)\s*格\s*[：:]\s*(.+)$/)
    if (!m) continue
    const n = Number(m[1])
    out.push({ n, at: Number(times[n - 1]) || 0, text: m[2].trim() })
  }
  return out.sort((a, b) => a.n - b.n)
}

/** 把模型爱加的 Markdown 星号、编号、「1. 画面内容：」这类模板前缀洗掉，让她读到的是干净的人话 */
export function tidySceneText(s) {  return String(s || '')
    .replace(/\*\*/g, '')
    .replace(/^\s*\d+\s*[.、．)]\s*/gm, '')      // 行首 1. / 2、 / 3)
    .replace(/^\s*[-*•·]\s*/gm, '')               // 行首 - / * / •
    .replace(/^\s*(画面内容|画面里在发生什么|画面上出现的文字|画面文字|一句话判断)[：:]\s*/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' / ')                  // 多行压成一行，用 / 隔开
    .replace(/(\s*\/\s*)+/g, ' / ')
    .replace(/^[\s/]+|[\s/]+$/g, '')
    .trim()
}

// 多帧描述压成一段给她看的东西（纯拼接，不再调模型，省 token）
export function fuseScenes(scenes) {
  if (!scenes || !scenes.length) return ''
  return scenes
    .map((s, i) => {
      const tag = Number.isFinite(Number(s.at)) && s.at !== null && s.at !== undefined
        ? `【第 ${i + 1} 帧 · 视频 ${fmtClock(s.at)}】`
        : `【第 ${i + 1} 帧】`
      return `${tag}${tidySceneText(s.text)}`
    })
    .join('\n')
}

/** 秒 → 分:秒 */
export function fmtClock(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

// ── 本地读画面文字（2026-12-22 加）────────────────────────────────────────
// 用的是 Windows 系统自带的 OCR（Windows.Media.Ocr），零下载、零费用、不联网。
// 它能做的是「把画面上的字读出来」：字幕、弹幕、标题、水印、界面文字；
// 做不到的是「看懂画面」——谁在做什么、什么场景，还是要视觉大模型。
// 实测：一张 1080p 帧约 1.5 秒。
export function ocrAvailable() {
  return existsSync(OCR_SCRIPT)
}

function runOcrOne(file, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT, '-ImagePath', file],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) { resolve({ ok: false, text: '', error: String(err?.message ?? err).slice(0, 200) }); return }
        const text = String(stdout || '').replace(/\s+/g, ' ').trim()
        resolve({ ok: true, text })
      },
    )
  })
}

const FFMPEG_BIN = process.env.FFMPEG || 'C:\\dswork\\ffmpeg\\bin\\ffmpeg.exe'

/** 先放大 2 倍再 OCR —— 视频截图里的字幕字号小，放大后识别率高不少 */
function upscaleForOcr(file) {
  const out = path.join(os.tmpdir(), `whale-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`)
  return new Promise((resolve) => {
    execFile(FFMPEG_BIN, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-vf', 'scale=iw*2:ih*2:flags=lanczos', out], { timeout: 40000, windowsHide: true }, (err) => {
      resolve(err ? null : out)
    })
  })
}

/** OCR 出来的中文常被逐字加空格，压回去；再去掉纯符号的碎片 */
export function tidyOcrText(s) {
  let t = String(s || '').replace(/\s+/g, ' ').trim()
  for (let i = 0; i < 6; i += 1) {
    const next = t.replace(/([\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]) (?=[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef])/g, '$1')
    if (next === t) break
    t = next
  }
  return t
    .split(' ')
    .filter((part) => part.length > 1 || /[\u4e00-\u9fffA-Za-z0-9]/.test(part))
    .join(' ')
    .trim()
}

/**
 * 对一批帧图做本地 OCR。
 * @returns {Promise<{ok:boolean, scenes:{file:string,at:number,text:string,engine:string}[], ms:number}>}
 */
export async function ocrFrames(files, opts = {}) {
  const t0 = Date.now()
  const list = (files || []).filter(Boolean)
  const times = Array.isArray(opts.times) ? opts.times : []
  if (!list.length || !ocrAvailable()) return { ok: false, scenes: [], ms: 0 }
  const scenes = []
  for (let i = 0; i < list.length; i += 1) {
    const big = await upscaleForOcr(list[i])
    const r = await runOcrOne(big || list[i], Number(opts.timeoutMs || 30000))
    if (big) { try { unlinkSync(big) } catch {} }
    if (r.ok && r.text) {
      const clean = tidyOcrText(r.text)
      if (clean) scenes.push({ file: list[i], at: Number(times[i]) || 0, text: clean, engine: '本地OCR' })
    }
  }
  return { ok: scenes.length > 0, scenes, ms: Date.now() - t0 }
}
