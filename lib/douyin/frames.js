// dsh-whale-cj / 抖音：从视频流抽帧 + 拼九宫格
//
// 为什么不再用「截屏」（2026-12-23 改）：
//   老办法是 tab.send('Page.captureScreenshot') 一帧一截，有两个迈不过去的坑 ——
//     ① 受播放进度限制：默认每 1800ms 截一张、只截 3 张，
//        结果 3 帧全落在视频开头 4 秒里（30 秒的视频等于只看了前 13%）✗
//     ② 每帧存一个文件、逐张发给视觉模型：9 帧 = 9 次请求，又慢又贵 ✗
//
// 实测发现的关键事实（2026-12-23，抖音自己的作品 7721793227904290083）：
//   页面里 `video.currentSrc` 就是完整 mp4 直链（不是 blob！），形如
//     https://v11-weba.douyinvod.com/.../video/tos/cn/.../?a=6383&...
//   ffmpeg 能直接读它，**不需要 Referer、不需要 UA**，`-ss` 精确定位可用，
//   `tile` 滤镜能把 N 张帧拼成一张九宫格 ✓
//
// B 站那边（tools/commands/bili-watch.mjs）早就是这么干的：playurl 拿直链 →
//   ffmpeg 抽帧 → tile 拼图 → 一次给模型看。这里把抖音对齐成同一套口径，两边一致。

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { findFfmpeg } from './audio.js'

const FF = findFfmpeg()

function run(args, timeout = 180000) {
  return new Promise((resolve) => {
    execFile(FF, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

/**
 * 从页面里拿视频直链和时长
 * @returns {Promise<{url:string, duration:number, width:number, height:number}|null>}
 *   拿不到（还没加载好 / 是 blob）就返回 null，调用方自己回退到截屏
 */
export async function videoSrc(tab) {
  try {
    const r = await tab.evalJS(`(() => {
      const v = document.querySelector('video');
      if (!v) return null;
      const u = String(v.currentSrc || v.src || '');
      return { url: u, duration: Number(v.duration) || 0, width: v.videoWidth || 0, height: v.videoHeight || 0 };
    })()`)
    if (!r?.url) return null
    if (/^blob:/i.test(r.url)) return null   // MSE 的 blob 地址 ffmpeg 读不了
    if (!Number.isFinite(r.duration) || r.duration <= 0.5) return null
    return r
  } catch { return null }
}

/** 画面变化点：ffmpeg 的 scene 过滤器空跑一遍，把 pts_time 抓出来 */
export async function sceneTimes(file, th = 0.3) {
  const r = await run(
    ['-hide_banner', '-i', file, '-vf', `select='gt(scene,${th})',metadata=print:file=-`, '-an', '-f', 'null', '-'],
    300000,
  )
  if (!r.ok && !r.stdout) return []
  const ts = [...r.stdout.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1]))
  return [...new Set(ts)].filter((t) => t > 0.2)
}

/**
 * 挑抽帧时间点：等间隔当骨架保覆盖，再把每帧吸附到 ±半格内最近的画面变化点
 * （这套是我在 bili-watch.mjs 里踩过两次才定下的：只按变化点挑会全挤在开头，
 *   只按等间隔又会漏掉只闪一两秒的关键画面）
 */
export function pickTimes(duration, n, scenes = []) {
  const uniform = Array.from({ length: n }, (_, i) => ((i + 0.5) * duration) / n)
  if (!scenes.length) {
    return { times: uniform, how: `等间隔（每 ${(duration / n).toFixed(1)} 秒一帧）`, snapped: 0 }
  }
  const half = duration / n / 2
  let snapped = 0
  const times = uniform.map((u) => {
    const near = scenes.filter((s) => Math.abs(s - u) <= half)
    if (!near.length) return u
    snapped += 1
    return near.reduce((b, s) => (Math.abs(s - u) < Math.abs(b - u) ? s : b), near[0])
  })
  return {
    times,
    how: `等间隔骨架 + 吸附画面变化点（${snapped}/${n} 帧落在切镜上）`,
    snapped,
  }
}

/** 把视频搬到本地（-c copy 只搬家不解码，比一边解码一边抽快得多）；失败返回 null */
export async function fetchTo(url, dest) {
  const r = await run(['-y', '-hide_banner', '-loglevel', 'error', '-i', url, '-c', 'copy', dest], 300000)
  try {
    if (r.ok && fs.statSync(dest).size > 10 * 1024) return dest
  } catch {}
  try { fs.unlinkSync(dest) } catch {}
  return null
}

/**
 * 按时间点抽帧，再拼成一张网格图
 * @returns {Promise<{sheet:string|null, files:string[], times:number[], cols:number, rows:number, grabbed:number}|null>}
 */
export async function grabAndTile({ src, times, outDir, tag = 'dy', cols = 3, tileW = 480 }) {
  fs.mkdirSync(outDir, { recursive: true })
  const tmp = path.join(outDir, `.${tag}-frames`)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  fs.mkdirSync(tmp, { recursive: true })

  const files = []
  for (let i = 0; i < times.length; i += 1) {
    const f = path.join(tmp, `f${String(i).padStart(2, '0')}.jpg`)
    const r = await run(['-y', '-hide_banner', '-loglevel', 'error',
      '-ss', Number(times[i]).toFixed(2), '-i', src, '-frames:v', '1', '-q:v', '2', f])
    // 抽失败就复制上一张顶位：序列缺号会让 ffmpeg 的 tile 直接中断
    if (!r.ok || !fs.existsSync(f)) {
      const prev = files[files.length - 1]
      if (prev) { try { fs.copyFileSync(prev, f) } catch {} }
    }
    if (fs.existsSync(f)) files.push(f)
  }
  if (!files.length) { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} ; return null }

  const rows = Math.ceil(files.length / cols)
  const sheet = path.join(outDir, `${tag}-${cols}x${rows}.jpg`)
  const r2 = await run(['-y', '-hide_banner', '-loglevel', 'error',
    '-i', path.join(tmp, 'f%02d.jpg'), '-vf', `scale=${tileW}:-1,tile=${cols}x${rows}`, '-frames:v', '1', sheet])
  return {
    sheet: r2.ok && fs.existsSync(sheet) ? sheet : null,
    files,
    tmpDir: tmp,
    cols,
    rows,
    grabbed: files.length,
  }
}

/** 临时目录（每次调用一个，用完自己删） */
export function workDir(tag) {
  return path.join(os.homedir(), '.dsh', 'whale-frames', `${tag}-${Date.now()}`)
}
