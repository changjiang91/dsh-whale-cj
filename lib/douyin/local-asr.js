// 本地听声音（2026-12-22）：SenseVoice-Small + sherpa-onnx，全程离线、零 API 费用
//
// 为什么用它：云端的 GLM-ASR 要按分钟付钱，而且音频要出境到智谱。
//   SenseVoice-Small 是阿里 FunAudioLLM 开源的中文识别模型（234M 参数，int8 量化后约 230MB），
//   官方基准里中文准确率明显强于同尺寸的 Whisper，速度也快得多。
//   sherpa-onnx 提供 Windows 预编译 exe，不需要 Python、不需要 GPU。
//
// 实测（这台 Athlon 3000G / 5.9GB 内存）：
//   模型加载约 9 秒（每次进程启动都要付一次），识别 RTF≈0.30（15 秒音频约 4.8 秒）
//   一次调用可以传多个 wav，模型只加载一次 —— 所以分段要批量送，不要一段一个进程。
//
// 它只输出文字（不带标点），不认歌名、不认说话人。
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const DEFAULT_DIR = 'C:\\dswork\\sherpa-onnx'

/** 找本地引擎的三个文件（exe / 模型 / 词表） */
export function findSherpa(cfg = {}) {
  const base = String(cfg.dir || process.env.WHALE_SHERPA_DIR || '').trim() || DEFAULT_DIR
  const exe = String(cfg.exe || '').trim() || path.join(base, 'sherpa-onnx-nightly-windows-x64-shared', 'bin', 'sherpa-onnx-offline.exe')
  const model = String(cfg.model || '').trim() || path.join(base, 'sensevoice', 'model.int8.onnx')
  const tokens = String(cfg.tokens || '').trim() || path.join(base, 'sensevoice', 'tokens.txt')
  return { dir: base, exe, model, tokens, ok: existsSync(exe) && existsSync(model) && existsSync(tokens) }
}

export function localReady(cfg = {}) {
  return findSherpa(cfg).ok
}

function runExe(exe, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(exe, args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      cwd: path.dirname(exe),          // 同目录的 dll 才能被加载
    }, (err, stdout, stderr) => {
      resolve({ err, out: String(stdout || '') + '\n' + String(stderr || '') })
    })
  })
}

// ── 本地标点（2026-12-22 加）───────────────────────────────────────────────
// CT-Transformer 标点模型：SenseVoice 出来的字是没有标点的一长串，靠它断句、加，。？
// 走的是 sherpa-onnx 的 Node 绑定，不是命令行 exe ——
//   Windows 命令行参数按系统 ANSI（GBK）编码传，中文进 exe 就变乱码（实测一堆 Invalid byte），
//   Node 绑定直接传 JS 字符串，没有这个坑，而且模型只加载一次可以复用。
import { createRequire } from 'node:module'
const requireCjs = createRequire(import.meta.url)

/** 找本地标点模型 + Node 绑定 */
export function findPunct(cfg = {}) {
  const s = findSherpa(cfg)
  const model = String(cfg.punctModel || '').trim() || path.join(s.dir, 'punct', 'model.onnx')
  const pkg = String(cfg.punctNode || process.env.WHALE_SHERPA_NODE || '').trim()
    || path.join(s.dir, 'node', 'node_modules', 'sherpa-onnx-node')
  return { model, pkg, ok: existsSync(model) && existsSync(pkg) }
}

export function punctReady(cfg = {}) {
  return findPunct(cfg).ok
}

// 模型 294MB，加载要 4~5 秒，所以进程内缓存住，别每次重载
let punctCache = { key: '', handle: null }

function loadPunctEngine(p, threads) {
  if (punctCache.handle && punctCache.key === p.model) return punctCache.handle
  const s = requireCjs(p.pkg)
  const handle = new s.OfflinePunctuation({ model: { ctTransformer: p.model, numThreads: threads } })
  punctCache = { key: p.model, handle }
  return handle
}

/**
 * 给一段没有标点的识别结果补标点。
 * @returns {Promise<{ok:boolean, text:string, ms:number, error?:string}>}
 */
export async function addPunctuation(text, opts = {}) {
  const t0 = Date.now()
  const src = String(text || '').replace(/\s+/g, ' ').trim()
  if (!src) return { ok: false, text: '', ms: 0, error: '没有文字' }
  const p = findPunct(opts.punct || opts.sherpa || {})
  if (!p.ok) return { ok: false, text: src, ms: 0, error: '标点模型没装好' }
  const threads = Math.max(1, Math.min(8, Number(opts.threads || 2)))
  let engine
  try {
    engine = loadPunctEngine(p, threads)
  } catch (e) {
    return { ok: false, text: src, ms: Date.now() - t0, error: '标点引擎加载失败：' + String(e?.message ?? e).slice(0, 200) }
  }
  // 一次别喂太长，按 400 字切（CT-Transformer 主要看句子内部上下文，切块影响很小）
  const MAX = 400
  const chunks = []
  for (let i = 0; i < src.length; i += MAX) chunks.push(src.slice(i, i + MAX))
  try {
    const out = chunks.map((c) => engine.addPunct(c)).join('')
    return { ok: true, text: out, ms: Date.now() - t0 }
  } catch (e) {
    return { ok: false, text: src, ms: Date.now() - t0, error: '加标点失败：' + String(e?.message ?? e).slice(0, 200) }
  }
}

const CJK = '\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef'

/** 合并多余空白；中文之间的空格去掉（中文本来不空格），英文单词之间保留单个空格 */
function tidyText(t) {
  return String(t)
    .replace(/\s+/g, ' ')
    .replace(new RegExp(`([${CJK}]) (?=[${CJK}])`, 'g'), '$1')
    .trim()
}

/**
 * 本地批量识别：一次进程、一次模型加载，识别多个 wav（16k 单声道）。
 * @param {string[]} files
 * @param {object} opts { sherpa, threads, timeoutMs }
 * @returns {Promise<{ok:boolean, items:{text:string,lang:string,emotion:string}[], ms:number, error?:string}>}
 */
export async function localTranscribeFiles(files, opts = {}) {
  const t0 = Date.now()
  const s = findSherpa(opts.sherpa || {})
  if (!s.ok) {
    return { ok: false, items: [], ms: 0, error: `本地识别引擎没装好：找不到 ${s.exe} 或模型文件` }
  }
  const list = (files || []).filter((f) => f && existsSync(f))
  if (!list.length) return { ok: false, items: [], ms: 0, error: '没有可识别的音频' }

  const threads = Math.max(1, Math.min(8, Number(opts.threads || 2)))
  const args = [
    `--tokens=${s.tokens}`,
    `--sense-voice-model=${s.model}`,
    `--num-threads=${threads}`,
    ...list,
  ]
  const r = await runExe(s.exe, args, Number(opts.timeoutMs || 900000))
  const lines = String(r.out).split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const items = []
  for (const ln of lines) {
    if (!ln.startsWith('{') || !ln.endsWith('}')) continue
    try {
      const j = JSON.parse(ln)
      if (typeof j.text !== 'string') continue
      items.push({
        text: tidyText(j.text),
        lang: String(j.lang || '').replace(/[<|>]/g, ''),
        emotion: String(j.emotion || '').replace(/[<|>]/g, ''),
      })
    } catch {}
  }
  if (!items.length) {
    const tail = String(r.out).slice(-300)
    return { ok: false, items: [], ms: Date.now() - t0, error: `本地识别没返回结果${r.err ? '：' + r.err.message : ''} ${tail}`.trim() }
  }
  return { ok: true, items, ms: Date.now() - t0 }
}
