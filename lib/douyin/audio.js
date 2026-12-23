// 听声音（2026-12-22）
//
// 解决的是「她看视频听不见」这个问题：DeepSeek 不看图也不听声。
//   看画面 —— 靠 vision.js 把帧读成文字
//   听声音 —— 就是这里：把视频音轨扒下来，切成 ≤28 秒的小段，交给智谱 GLM-ASR 转成文字
//
// 为什么要切段：GLM-ASR-2512 单次音频有硬限制（≤25MB、≤30 秒），短视频切 1–4 段就够。
// 代价：ASR 按量计费，实测 16 元/百万 token ≈ 每分钟音频约 1 分钱。
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { localTranscribeFiles, localReady, findSherpa, addPunctuation, punctReady } from './local-asr.js'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ffmpeg 找法（2026-12-23 加强）：环境变量 → ~/.dsh/bin → 常见安装位置 → PATH 里实测
//   以前只试两个写死路径 + 交给 PATH，换台机器、或者 ffmpeg 装在别处就找不到。
//   现在多覆盖：自己放在 ~/.dsh/bin 的、winget/choco 装的、macOS/Linux 常见位，
//   最后用 where/which 真的问一遍系统。结果缓存，不用每次调都找一遍。
const BIN_NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
const FFMPEG_CANDIDATES = [
  process.env.FFMPEG,
  process.env.FFMPEG_PATH,
  path.join(os.homedir(), '.dsh', 'bin', BIN_NAME),
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', BIN_NAME) : '',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
  '/usr/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/opt/homebrew/bin/ffmpeg',
].filter(Boolean)

let _ffPath = ''

export function findFfmpeg() {
  if (_ffPath) return _ffPath
  for (const c of FFMPEG_CANDIDATES) {
    try { if (existsSync(c)) { _ffPath = c; return _ffPath } } catch {}
  }
  // 让系统自己说 ffmpeg 在哪（PATH 里可能有，但可能是别的名字/位置）
  try {
    const bin = process.platform === 'win32' ? 'where' : 'which'
    const out = execFileSync(bin, ['ffmpeg'], { encoding: 'utf8', timeout: 6000, windowsHide: true })
    const first = String(out || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]
    if (first && existsSync(first)) { _ffPath = first; return _ffPath }
  } catch {}
  _ffPath = 'ffmpeg' // 兜底交给 PATH，真没有就由 ffmpegReady() 报 false
  return _ffPath
}

let _ffReady = null

/** ffmpeg 到底能不能用（真跑一次 -version 才算数，光有文件也可能是坏的） */
export function ffmpegReady() {
  if (_ffReady !== null) return _ffReady
  try {
    execFileSync(findFfmpeg(), ['-version'], { timeout: 8000, windowsHide: true, stdio: 'ignore' })
    _ffReady = true
  } catch {
    _ffReady = false
  }
  return _ffReady
}

const run = (exe, args, timeout = 120000) => new Promise((resolve) => {
  execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ ok: !err, code: err?.code ?? 0, out: String(stdout ?? ''), err: String(stderr ?? '') })
  })
})

/** 从正在播放的视频页里拿到媒体直链 */
export async function getMediaUrl(tab) {
  return await tab.evalJS(`(() => {
    const v = document.querySelector('video');
    if (!v) return '';
    return v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '') || '';
  })()`)
}

/**
 * 抓真实媒体地址（2026-12-22 关键修正）
 *
 * 实测：B 站和抖音的 <video> 里都是 `blob:` 地址（MSE 流），fetch 不了 —— 直接拿 src 是死路。
 * 正确做法：打开 CDP 的 Network 域，重新加载页面，从真实网络请求里把视频/音频的 URL 捡出来。
 */
export async function captureMediaUrls(tab, opts = {}) {
  const waitMs = Number(opts.waitMs ?? 10000)
  const reload = opts.reload !== false
  const found = []
  const looksLikeMedia = (u) => {
    if (!u || !/^https?:/i.test(u)) return false
    if (/\/log\/|data\.bilibili\.com|\/web\?/i.test(u)) return false        // 埋点请求
    if (/douyinstatic\.com|fonts\.bytedance\.com|mssdk\.bytedance\.com/i.test(u)) return false  // 抖音静态资源/图标/字体
    return /\.(mp4|m4s|m4a|mp3|aac|webm)(\?|$)/i.test(u) ||
      /upgcxcode|douyinvod|bytecdn|zjcdn|bilivideo\.com/i.test(u)
  }
  const push = (u, mime) => { if (u && !found.some((x) => x.url === u)) found.push({ url: u, mime: mime || '' }) }

  await tab.send('Network.enable')
  const off1 = tab.on('Network.requestWillBeSent', (p) => {
    const u = p?.request?.url || ''
    if ((p?.type === 'Media' && looksLikeMedia(u)) || looksLikeMedia(u)) push(u, '')
  })
  const off2 = tab.on('Network.responseReceived', (p) => {
    const mime = String(p?.response?.mimeType || '')
    if (/^(video|audio)\//i.test(mime)) push(p.response.url, mime)
  })

  if (reload) {
    try { await tab.send('Page.reload', { ignoreCache: true }) } catch {}
  }
  const end = Date.now() + waitMs
  while (Date.now() < end) await sleep(400)
  off1()
  off2()
  return found
}

/** 把抓到的候选排个序：要听声音，就优先音频流 */
export function pickBestMedia(list) {
  if (!list || !list.length) return null
  const isAudio = (x) => /^audio\//i.test(x.mime) ||
    /-3021[0-9]|-3023[0-9]|-30280|media-audio|\/audio\/|audio[-_.]/i.test(x.url)
  const isVideo = (x) => /^video\//i.test(x.mime) || /-100[0-9]{2,3}|media-video|\/video\//i.test(x.url)
  const score = (x) => {
    let s = 0
    if (isAudio(x)) s += 200        // 只要能抽音轨，音频流最省事
    if (isVideo(x)) s += 80         // 视频流也常带音轨，做备选
    if (/\.mp4(\?|$)/i.test(x.url)) s += 30
    if (/\.m4a(\?|$)/i.test(x.url)) s += 40
    if (/\.m4s(\?|$)/i.test(x.url)) s += 5
    return s
  }
  return [...list].sort((a, b) => score(b) - score(a))[0]
}

/** 下载媒体到本地（带 referer，抖音防盗链认这个） */
export async function downloadMedia(url, outFile, opts = {}) {
  const maxBytes = Number(opts.maxBytes ?? 120 * 1024 * 1024)
  const r = await fetch(url, {
    headers: { referer: opts.referer || 'https://www.douyin.com/', 'user-agent': UA, accept: '*/*' },
    signal: AbortSignal.timeout(Number(opts.timeoutMs ?? 180000)),
  })
  if (!r.ok) throw new Error(`下载失败 HTTP ${r.status}`)
  const declared = Number(r.headers.get('content-length') || 0)
  if (declared && declared > maxBytes) throw new Error(`文件太大：${(declared / 1048576).toFixed(1)}MB（上限 ${(maxBytes / 1048576) | 0}MB）`)
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length > maxBytes) throw new Error(`文件太大：${(buf.length / 1048576).toFixed(1)}MB`)
  mkdirSync(path.dirname(outFile), { recursive: true })
  writeFileSync(outFile, buf)
  return { file: outFile, bytes: buf.length }
}

/**
 * 抖音专用：直接问详情接口要整片地址（2026-12-22 实测可用）
 *
 * 为什么要这一步：抖音网页版播放器是 MSE，<video> 里是 blob:，网络请求是 m4s 分片，
 * 拿不到"一个完整音频文件"。但页面自己的 /aweme/v1/web/aweme/detail/ 接口会返回
 * play_addr.url_list（完整 mp4），带 cookie 在页面里请求不会被风控拦。
 */
export async function douyinDirectUrl(tab, awemeId) {
  let id = String(awemeId || '').match(/(\d{15,25})/)?.[1] || ''
  if (!id) {
    try {
      const u = await tab.evalJS('location.href')
      id = String(u).match(/video\/(\d{15,25})/)?.[1] || ''
    } catch {}
  }
  if (!id) return ''
  return await tab.evalJS(`(async () => {
    try {
      const res = await fetch("/aweme/v1/web/aweme/detail/?aweme_id=${id}&device_platform=webapp&aid=6383", { credentials: "include" })
      const j = await res.json()
      const pa = j && j.aweme_detail && j.aweme_detail.video && j.aweme_detail.video.play_addr
      const list = (pa && pa.url_list) || []
      return list[0] || ""
    } catch (e) { return "" }
  })()`)
}

/**
 * 直接从网址抽音轨（不先下载整片）
 *
 * 抖音一个 12 分钟视频 170MB+，整片下载要等很久还可能超上限。
 * ffmpeg 支持 http 输入 + -t 限时长，只读需要的那一段，实测 30 秒音频 2.2 秒抽完。
 */
export async function extractAudioFromUrl(url, outFile, opts = {}) {
  const ff = findFfmpeg()
  const t = Number(opts.maxSeconds ?? 0)
  const hdrs = `Referer: ${opts.referer || 'https://www.douyin.com/'}\r\nUser-Agent: ${UA}\r\n`
  // 统一输出 16k 单声道 PCM wav：本地 SenseVoice 要 wav，云端 ASR 也吃 wav
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-headers', hdrs, '-i', url, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le']
  if (t > 0) args.push('-t', String(t))
  args.push(outFile)
  mkdirSync(path.dirname(outFile), { recursive: true })
  const r = await run(ff, args, Number(opts.timeoutMs ?? 180000))
  if (!r.ok || !existsSync(outFile)) {
    const hint = /does not contain any stream|Output file .* does not contain/i.test(r.err) ? '这个视频没有音轨（纯画面）' : r.err.slice(0, 300)
    return { ok: false, error: hint || '抽音轨失败' }
  }
  const seconds = await probeDuration(outFile)
  if (!seconds) return { ok: false, error: '抽出来的音轨是空的' }
  return { ok: true, file: outFile, seconds: Math.round(seconds * 10) / 10, bytes: statSync(outFile).size }
}

/** 读时长（秒）；读不到返回 0 */
export async function probeDuration(file) {
  const r = await run(findFfmpeg(), ['-hide_banner', '-i', file], 30000)
  const m = r.err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (!m) return 0
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

/**
 * 从本地媒体文件抽音轨成 16k 单声道 wav。
 * @returns {Promise<{ok:boolean, file?:string, seconds?:number, error?:string}>}
 */
export async function extractAudio(mediaFile, outFile) {
  const ff = findFfmpeg()
  const r = await run(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-i', mediaFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outFile], 180000)
  if (!r.ok || !existsSync(outFile)) {
    const hint = /does not contain any stream|Output file .* does not contain/i.test(r.err) ? '这个视频没有音轨（纯画面）' : r.err.slice(0, 300)
    return { ok: false, error: hint || '抽音轨失败' }
  }
  const seconds = await probeDuration(outFile)
  return { ok: true, file: outFile, seconds: Math.round(seconds * 10) / 10, bytes: statSync(outFile).size }
}

/** 按 ≤maxSec 切片（不切也能过就不切） */
export async function segmentAudio(srcFile, dir, maxSec = 28) {
  const total = await probeDuration(srcFile)
  if (!total || total <= maxSec) return [{ file: srcFile, from: 0, to: total || 0 }]
  const parts = []
  const ff = findFfmpeg()
  let i = 0
  for (let start = 0; start < total; start += maxSec) {
    i += 1
    const out = path.join(dir, `part-${String(i).padStart(2, '0')}.wav`)
    const r = await run(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(start), '-t', String(maxSec), '-i', srcFile, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out], 60000)
    if (r.ok && existsSync(out)) parts.push({ file: out, from: start, to: Math.min(start + maxSec, total) })
  }
  return parts.length ? parts : [{ file: srcFile, from: 0, to: total }]
}

/** 单段转写 */
export async function transcribe(file, opts = {}) {
  const apiKey = opts.apiKey
  if (!apiKey) throw new Error('没有可用的 API Key（设置页「视觉引擎」里填智谱的）')
  const base = String(opts.baseUrl || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '')
  const url = base.endsWith('/audio/transcriptions') ? base : `${base}/audio/transcriptions`
  const buf = (await import('node:fs')).readFileSync(file)
  const fd = new FormData()
  fd.append('model', opts.model || 'glm-asr-2512')
  fd.append('stream', 'false')
  const mime = /\.wav$/i.test(file) ? 'audio/wav' : 'audio/mpeg'
  fd.append('file', new Blob([buf], { type: mime }), path.basename(file))
  const r = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}` },
    body: fd,
    signal: AbortSignal.timeout(Number(opts.timeoutMs ?? 90000)),
  })
  if (!r.ok) throw new Error(`ASR HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)
  const j = await r.json()
  return String(j?.text ?? '').trim()
}

/**
 * 一条视频的完整「听」流程：拿直链 → 抽音轨 → 切段 → 转写。
 * @param {object} opts
 * @param {number} [opts.maxSeconds=180] 只听前 N 秒；**传 0 表示听全片**
 * @param {number} [opts.maxSegments=120] 最多转写几段（每段 ≤28/60 秒），防止超长视频失控
 * @param {'local'|'cloud'|'auto'} [opts.engine='auto'] 本地 SenseVoice / 云端 GLM-ASR / 自动（本地装了就用本地）
 * @returns {Promise<{ok:boolean, text:string, segments:{from:number,to:number,text:string}[], seconds:number, fullLength:number, parts:number, truncated:boolean, engine:string, ms:number, error?:string}>}
 */
export async function hearVideo(tab, opts = {}) {
  const t0 = Date.now()
  const apiKey = opts.apiKey
  const workDir = opts.workDir || path.join(os.homedir(), '.dsh', 'whale-audio', String(opts.id || Date.now()).slice(0, 32))
  const wantSec = Number(opts.maxSeconds ?? 180)
  const maxSeconds = wantSec > 0 ? wantSec : 0          // 0 = 全片，不截
  const maxSegments = Math.max(1, Math.min(240, Number(opts.maxSegments ?? 120)))

  // 选引擎：本地装了且允许 → 本地；否则云端
  const want = String(opts.engine || 'auto')
  const localOk = localReady(opts.sherpa)
  const useLocal = want === 'local' ? localOk : want === 'cloud' ? false : localOk
  const engine = useLocal ? 'local' : 'cloud'
  // 本地没有 30 秒硬限，段可以切长一点，减少段数；云端必须 ≤28 秒
  const segSec = useLocal ? 60 : 28

  const cleanup = opts.cleanup !== false
  const empty = { ok: false, text: '', segments: [], seconds: 0, fullLength: 0, parts: 0, truncated: false, engine }
  const made = []
  try {
    // 先试页面里的 src（有时是真地址），blob: 的直接走网络抓包
    // 1) 抖音：走详情接口拿整片直链（分片流抓不出完整音频）
    let pageUrl = ''
    try { pageUrl = await tab.evalJS('location.href') } catch {}
    let mediaUrl = ''
    let referer = opts.referer || ''
    if (/douyin\.com/i.test(String(pageUrl))) {
      mediaUrl = await douyinDirectUrl(tab, opts.awemeId)
      referer = referer || 'https://www.douyin.com/'
    }
    // 2) 其他站（B 站等）：先看 src，blob: 就走网络抓真实地址（实测能抓到音频流）
    if (!mediaUrl) {
      let u = await getMediaUrl(tab)
      if (!u || u.startsWith('blob:')) {
        const list = await captureMediaUrls(tab, { reload: true, waitMs: Number(opts.waitMs ?? 13000) })
        u = pickBestMedia(list)?.url || ''
      }
      mediaUrl = u
    }
    if (!mediaUrl) return { ...empty, ms: Date.now() - t0, error: '抓不到真实媒体地址（页面可能没真正开始播放）' }

    // 3) ffmpeg 直读网址抽音轨（maxSeconds=0 表示整条都抽，不下载整片）
    mkdirSync(workDir, { recursive: true })
    const wav = path.join(workDir, 'audio.wav')
    made.push(wav)
    const ex = await extractAudioFromUrl(mediaUrl, wav, { referer, maxSeconds })
    if (!ex.ok) return { ...empty, ms: Date.now() - t0, error: ex.error }

    const fullLength = ex.seconds || 0
    const seconds = maxSeconds > 0 ? Math.min(fullLength, maxSeconds) : fullLength

    let parts = await segmentAudio(wav, workDir, segSec)
    if (maxSeconds > 0) {
      parts = parts
        .filter((p) => p.from < maxSeconds)
        .map((p) => ({ ...p, to: Math.min(p.to, maxSeconds) }))
    }
    const truncated = parts.length > maxSegments
    if (truncated) parts = parts.slice(0, maxSegments)

    // 逐段转写，每段记下起止秒数 —— 这是「时间轴」的另一半（另一半是截图时刻）
    const segments = []
    if (useLocal) {
      // 本地：所有分段一次送进同一个进程，模型只加载一次
      const r = await localTranscribeFiles(parts.map((p) => p.file), {
        sherpa: opts.sherpa,
        threads: opts.threads,
        timeoutMs: opts.timeoutMs,
      })
      if (!r.ok) return { ...empty, ms: Date.now() - t0, error: r.error }
      parts.forEach((p, i) => {
        const it = r.items[i]
        segments.push({ from: p.from, to: p.to, text: it ? String(it.text || '').trim() : '' })
      })
      // 本地识别结果没有标点，默认再过一遍 CT-Transformer 标点模型（punct:false 可关）
      if (opts.punct !== false && punctReady(opts.sherpa)) {
        for (const seg of segments) {
          if (!seg.text) continue
          const z = await addPunctuation(seg.text, { sherpa: opts.sherpa, threads: opts.threads })
          if (z.ok && z.text) seg.text = z.text
        }
      }
    } else {
      for (const p of parts) {
        let text = ''
        let error = ''
        try {
          text = await transcribe(p.file, { apiKey, baseUrl: opts.baseUrl, model: opts.model })
        } catch (e) {
          error = String(e.message || e).slice(0, 80)
        }
        segments.push({ from: p.from, to: p.to, text: text || '', ...(error ? { error } : {}) })
      }
    }
    for (const p of parts) made.push(p.file)
    const spoken = segments.filter((s) => s.text)
    return {
      ok: spoken.length > 0,
      text: spoken.map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim(),
      segments: spoken,
      seconds,
      fullLength,
      parts: parts.length,
      truncated,
      engine,
      ms: Date.now() - t0,
    }
  } catch (e) {
    return { ...empty, ms: Date.now() - t0, error: String(e.message || e).slice(0, 300) }
  } finally {
    if (cleanup) {
      for (const f of made) { try { unlinkSync(f) } catch {} }
      try {
        const left = (await import('node:fs')).readdirSync(workDir)
        if (!left.length) (await import('node:fs')).rmdirSync(workDir)
      } catch {}
    }
  }
}
