// 抖音页面操作：刷精选/推荐、看单条视频、读评论区、填评论、点发送
// 全部走真实 Edge 页面（CDP），不碰接口签名，风控压力最小
import { sleep } from './cdp.js'
import { mkdirSync, writeFileSync, statSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { videoSrc, sceneTimes, pickTimes, fetchTo, grabAndTile } from './frames.js'
import { ffmpegReady } from './audio.js'

export const HOME_URL = 'https://www.douyin.com/jingxuan'
export const videoUrl = (id) => `https://www.douyin.com/video/${id}`

// ---------- 页面内小工具（注入到页面执行的字符串） ----------
const CARD_SNIPPET = `(() => {
  const cards = [...document.querySelectorAll('.discover-video-card-item')];
  return cards.map((el) => {
    const img = el.querySelector('img');
    const lines = (el.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
    return {
      id: el.getAttribute('data-aweme-id') || el.id || '',
      cover: img ? img.src : '',
      alt: img ? (img.alt || '') : '',
      lines,
    };
  });
})()`

function parseCard(c) {
  const lines = c.lines || []
  const dur = lines.find((l) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(l)) || ''
  const play = lines.find((l) => /^[\d.]+[万亿w]?$/.test(l) && l !== dur) || ''
  const authorLine = lines.find((l) => l.startsWith('@')) || ''
  const author = authorLine.replace(/^@/, '').split('·')[0].trim()
  // 日期可能跟在作者后面（@作者 · 11月24日），也可能单独一行（· 11月24日）
  const dateFromAuthor = authorLine.includes('·') ? authorLine.split('·').slice(1).join('·').trim() : ''
  const dateLine = lines.find((l) => l.startsWith('·')) || ''
  const date = dateFromAuthor || dateLine.replace(/^·\s*/, '').trim()
  const title = c.alt || lines.filter((l) => l !== dur && l !== play && !l.startsWith('@') && !l.startsWith('·'))[0] || ''
  return { id: c.id, title, author, date, duration: dur, plays: play, cover: c.cover, url: c.id ? videoUrl(c.id) : '' }
}

// 真视频的 aweme id 是 19 位数字；广告/推广卡片 id 很短，直接丢掉
const REAL_ID = /^\d{19}$/

// ---------- 刷首页 ----------
export async function scrapeFeed(tab, { pages = 2, max = 30 } = {}) {
  await tab.goto(HOME_URL, 7000)
  const seen = new Map()
  for (let p = 0; p < Math.max(1, pages); p += 1) {
    const raw = await tab.evalJS(CARD_SNIPPET)
    for (const c of raw || []) {
      const item = parseCard(c)
      if (!item.id || !REAL_ID.test(item.id)) continue
      if (!seen.has(item.id)) seen.set(item.id, item)
    }
    if (seen.size >= max) break
    await tab.scrollBy(3)
  }
  return [...seen.values()].slice(0, max)
}

// ---------- 登录态 ----------
export async function checkLogin(tab) {
  return await tab.evalJS(`(() => {
    const body = document.body.innerText || '';
    const needLoginText = /请先登录后发表评论|登录后可发布弹幕|登录后免费畅享/.test(body);
    const loginBtn = [...document.querySelectorAll('button,div,span')].some((el) => (el.innerText || '').trim() === '立即登录' || (el.innerText || '').trim() === '登录');
    const avatar = !!document.querySelector('img[class*="avatar"], [data-e2e="live-avatar"] img');
    return { needLoginText, loginBtn, avatar, loggedIn: !needLoginText && (!loginBtn || avatar) };
  })()`)
}

// ---------- 看单条视频 ----------
export async function watchVideo(tab, awemeId, { stayMs = 4000, comments = 8 } = {}) {
  await tab.goto(videoUrl(awemeId), 6000)
  await sleep(stayMs)
  return await tab.evalJS(`(() => {
    const txt = (sel) => { const el = document.querySelector(sel); return el ? (el.innerText || '').trim() : ''; };
    const info = txt('[data-e2e="detail-video-info"]');
    const body = document.body.innerText || '';
    const stats = [...document.querySelectorAll('[data-e2e="video-player-digg"], [data-e2e="feed-comment-icon"], [data-e2e="video-player-collect"], [data-e2e="video-player-share"]')]
      .map((el) => (el.innerText || '').trim()).filter(Boolean);
    const cmts = [...document.querySelectorAll('[data-e2e="comment-item"]')].slice(0, ${comments})
      .map((el) => (el.innerText || '').replace(/\\n+/g, ' | ').trim().slice(0, 200));
    const pageTitle = (document.title || '').replace(/\\s*-\\s*抖音$/, '').trim();
    const h1 = (document.querySelector('h1') ? document.querySelector('h1').innerText : '').trim();
    return {
      url: location.href,
      title: pageTitle || h1 || (info ? info.split('\\n')[0] : ''),
      info: info.slice(0, 600),
      publishTime: txt('[data-e2e="detail-video-publish-time"]'),
      author: txt('[data-e2e="user-info"]').split('\\n')[0] || '',
      stats,
      comments: cmts,
      needLogin: /请先登录后发表评论/.test(body),
      hasBox: !!document.querySelector('[contenteditable="true"], textarea, [data-e2e="comment-input"]'),
    };
  })()`)
}

// ---------- 评论区：点开 → 输入 → 发送 ----------
// 抖音评论框是 Draft.js：默认只有一个占位 div「留下你的精彩评论吧」，
// 必须点开才会出现真正的 contenteditable（.public-DraftEditor-content）；
// 发送按钮是右侧粉色圆箭头，没有文字，class 带 wchsYBpK
const BOX_CANDIDATES = [
  '.public-DraftEditor-content',
  '.comment-input-inner-container [contenteditable="true"]',
  '.comment-input-inner-container textarea',
  '[contenteditable="true"]',
  'textarea',
]

// 点开评论输入区
export async function openCommentBox(tab) {
  return await tab.evalJS(`(() => {
    const c = document.querySelector('.comment-input-inner-container');
    if (!c) return { ok: false, why: '页面上没有评论输入容器' };
    c.scrollIntoView({ block: 'center' });
    if (/comment-input-container-focus/.test(String(c.className))) return { ok: true, already: true };
    const r = c.getBoundingClientRect();
    const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || c;
    t.click();
    c.click();
    return { ok: true, focused: /comment-input-container-focus/.test(String(c.className)) };
  })()`)
}

export async function findCommentBox(tab) {
  const res = await tab.evalJS(`(() => {
    const sels = ${JSON.stringify(BOX_CANDIDATES)};
    const hits = [];
    for (const s of sels) {
      document.querySelectorAll(s).forEach((el) => {
        const r = el.getBoundingClientRect();
        hits.push({ sel: s, tag: el.tagName, cls: String(el.className).slice(0, 100), w: Math.round(r.width), h: Math.round(r.height) });
      });
    }
    const body = document.body.innerText || '';
    return { hits, needLogin: /请先登录后发表评论/.test(body), opened: !!document.querySelector('.comment-input-container-focus') };
  })()`)
  return res
}

// 展开并聚焦输入框
export async function focusCommentBox(tab) {
  await openCommentBox(tab)
  await sleep(900)
  return await tab.evalJS(`(() => {
    const sels = ${JSON.stringify(BOX_CANDIDATES)};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      el.scrollIntoView({ block: 'center' });
      el.focus();
      el.click();
      return { ok: true, sel: s, tag: el.tagName };
    }
    return { ok: false };
  })()`)
}

// 清空输入框（Ctrl+A → Backspace）
export async function clearCommentBox(tab) {
  await tab.evalJS(`(() => {
    const el = document.querySelector('.public-DraftEditor-content') || document.querySelector('[contenteditable="true"]');
    if (el) { el.focus(); el.click(); }
    return true;
  })()`)
  await sleep(200)
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await sleep(300)
}

// ⭐ 2026-12-24：只往「当前已经聚焦的那个编辑器」里打字，绝不去点底部主评论区。
//   实测踩到的坑：douyin_reply_comment 点完某条评论的「回复」，页面确实进了回复模式
//   （出现「回复@某某」，焦点落在一个独立的 Draft 编辑器上，它不在 .comment-input-inner-container 里），
//   但紧接着 typeComment 又调 focusCommentBox 去点主评论框 ——
//   那一下会让抖音退出回复模式，字被填进主评论框，发出去就变成一条新评论，
//   而不是在那个人下面回复 ✗
export async function typeIntoFocused(tab, text) {
  const st = await tab.evalJS(`(() => {
    const ae = document.activeElement;
    const inEditor = !!(ae && (ae.isContentEditable || ae.tagName === 'TEXTAREA'
      || (ae.closest && ae.closest('.public-DraftEditor-content'))
      || (ae.getAttribute && ae.getAttribute('contenteditable') === 'true')));
    // 「回复某人」的输入框和底部主评论框都是同一个 class，靠 class 分不出来；
    //   comment-input-inner-container 也不止一个（回复框外面也套了同名容器）。
    //   实测（2026-12-24）：底部贴边那个容器才是「发新评论」的主框（容器 top≈792 / 窗口高 808），
    //   回复框嵌在评论区里（top≈511）。所以按「是否落在底部容器」来判。
    let inMainBox = false;
    if (ae && ae.getBoundingClientRect) {
      const ctrs = [...document.querySelectorAll('.comment-input-inner-container')];
      const bottom = ctrs.find((c) => c.getBoundingClientRect().top > window.innerHeight * 0.7);
      inMainBox = !!(bottom && bottom.contains(ae));
      if (!bottom && ae.getBoundingClientRect().top > window.innerHeight * 0.85) inMainBox = true;
    }
    return { inEditor, inMainBox, tag: ae ? ae.tagName : '', cls: ae ? String(ae.className || '').slice(0, 80) : '' };
  })()`)
  if (!st || !st.inEditor) {
    return { ok: false, reason: `焦点不在输入框里（当前焦点是 ${st ? st.tag : '?'}）`, focused: st }
  }
  if (st.inMainBox) {
    return { ok: false, reason: '焦点落在底部「发新评论」的框上，不是回复某个人的框 —— 不写，免得又变成一条新评论', focused: st }
  }
  try {
    await tab.send('Input.insertText', { text })
  } catch (e) {
    return { ok: false, reason: 'insertText 失败：' + e.message }
  }
  await sleep(400)
  const got = await readFocusedValue(tab)
  return got && String(got.value || '').trim()
    ? { ok: true, sel: 'focused', value: String(got.value).slice(0, 200) }
    : { ok: false, reason: '打了字但框里是空的' }
}

// 读「当前焦点所在编辑器」里的内容（确认填进去了 / 发完清空了）
export async function readFocusedValue(tab) {
  return await tab.evalJS(`(() => {
    const ae = document.activeElement;
    const el = (ae && ae.closest && ae.closest('.public-DraftEditor-content'))
      || (ae && (ae.isContentEditable || ae.tagName === 'TEXTAREA') ? ae : null);
    if (!el) return { ok: false, value: '' };
    const v = el.isContentEditable ? (el.innerText || '') : (el.value || '');
    return { ok: true, value: v };
  })()`)
}

// 输入文字：优先 CDP Input.insertText（触发真实 input 事件，受控组件认）
// opts.keepFocus = true → 不碰主评论框，只往当前焦点里打（回复别人的评论必须这样）
export async function typeComment(tab, text, opts = {}) {
  if (opts && opts.keepFocus) {
    return await typeIntoFocused(tab, text)
  }
  await focusCommentBox(tab)
  await sleep(400)
  try {
    await tab.send('Input.insertText', { text })
  } catch {
    // 兜底：走 execCommand
  }
  await sleep(400)
  const got = await tab.evalJS(`(() => {
    const sels = ${JSON.stringify(BOX_CANDIDATES)};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const v = el.isContentEditable ? (el.innerText || '') : (el.value || '');
      if (v.trim()) return { ok: true, sel: s, value: v.slice(0, 200) };
    }
    return { ok: false };
  })()`)
  if (got?.ok) return got
  // 再兜底一次
  await tab.evalJS(`(() => {
    const sels = ${JSON.stringify(BOX_CANDIDATES)};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      el.focus();
      document.execCommand('insertText', false, ${JSON.stringify(text)});
      return true;
    }
    return false;
  })()`)
  await sleep(300)
  return await tab.evalJS(`(() => {
    const sels = ${JSON.stringify(BOX_CANDIDATES)};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const v = el.isContentEditable ? (el.innerText || '') : (el.value || '');
      if (v.trim()) return { ok: true, sel: s, value: v.slice(0, 200) };
    }
    return { ok: false };
  })()`)
}

// 找发送按钮（不点）——抖音发送键是右侧粉色圆箭头，class 带 wchsYBpK
// 2026-12-24：页面里可能同时有两个 —— 底部「发新评论」那个（主框没展开时是 0×0，看不见）
//   和「回复某条评论」时那条评论自己的发送键。必须挑**看得见的那个**，
//   否则点的是隐藏按钮、点了等于没点（实测就是这样：found=true 但 visible=false、坐标 0,0）。
// ⚠ 这两段必须是完整表达式：evalJS 只能回传能 JSON 化的值，不能把 DOM 元素传出来。
const SEND_PICK = `(function () {
  const vis = (x) => { const r = x.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
  const cands = [...document.querySelectorAll('.commentInput-right-ct span.wchsYBpK')];
  let el = cands.find(vis) || null;
  if (!el) el = cands.find((x) => x.querySelector('path[fill="#FE2C55"]')) || null;
  if (!el && cands.length) el = cands[0];
  if (!el) {
    const ae = document.activeElement;
    const ed = (ae && ae.closest && ae.closest('.public-DraftEditor-content')) || ae;
    let box = ed && ed.parentElement;
    for (let i = 0; i < 6 && box; i++) {
      const c = [...box.querySelectorAll('span, div, button')].filter((s) => {
        const r = s.getBoundingClientRect();
        return !!s.querySelector('svg') && r.width > 12 && r.height > 12 && r.width < 60 && r.height < 60;
      });
      if (c.length) { el = c[c.length - 1]; break; }
      box = box.parentElement;
    }
  }
  return el;
})()`

export async function findSendButton(tab) {
  return await tab.evalJS(`(() => {
    const el = ${SEND_PICK};
    if (!el) return { found: false, reason: '没找到发送箭头（可能输入框没展开）' };
    const r = el.getBoundingClientRect();
    return {
      found: true,
      sel: String(el.className || '').slice(0, 40),
      pink: !!el.querySelector('path[fill="#FE2C55"]'),
      visible: r.width > 2 && r.height > 2,
      x: Math.round(r.left),
      y: Math.round(r.top),
    };
  })()`)
}

export async function clickSend(tab) {
  return await tab.evalJS(`(() => {
    const el = ${SEND_PICK};
    if (!el) return { ok: false, why: '没找到发送箭头' };
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) return { ok: false, why: '发送箭头是隐藏的（0×0），点了没用' };
    el.click();
    return { ok: true };
  })()`)
}

// 发送后校验：输入框是否被清空
export async function readBoxValue(tab) {
  return await tab.evalJS(`(() => {
    const sels = ${JSON.stringify(BOX_CANDIDATES)};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const v = el.isContentEditable ? (el.innerText || '') : (el.value || '');
      return { sel: s, value: v };
    }
    return null;
  })()`)
}

// ---------- 抽帧看图（2026-12-22 主人要求）----------
// DeepSeek 主模型是纯文本，看不见画面，靠 modlens 这个外挂视觉引擎把图转成文字证据。
// 所以这里只负责「把画面截下来存成 png」，看图交给 modlens_read_image。
// 只截 video 元素那块区域，不要把侧边评论栏和各种按钮一起截进去（那是噪音，还更费 token）。
const VIDEO_RECT_SNIPPET = `(() => {
  const v = document.querySelector('video');
  if (!v) return null;
  const b = v.getBoundingClientRect();
  if (b.width < 80 || b.height < 80) return null;
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), paused: v.paused };
})()`

// 读视频元素的位置 + 当前播放时刻（时刻用来做时间轴对齐）
const VIDEO_PROBE_SNIPPET = `(() => {
  const v = document.querySelector('video');
  if (!v) return null;
  const b = v.getBoundingClientRect();
  return {
    x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height),
    paused: v.paused, t: Number(v.currentTime || 0), dur: Number(v.duration || 0),
  };
})()`

/**
 * 在正在播放的视频页上连拍几张
 * @param {object} opts
 * @param {number} [opts.count=3]       最多抽几帧（上限 30）
 * @param {number} [opts.intervalMs]    每隔多少毫秒抽一帧（默认 1800；也就是约 0.5 秒一帧）
 * @param {number} [opts.quality=80]    JPEG 质量，越低越快越小，但小字字幕会糊
 * @returns {Promise<{dir:string, files:string[], framesTimed:{file:string,at:number}[], intervalMs:number, duration:number}>}
 */
// 走视频流的抽帧（2026-12-23 新增）——captureFrames 的第一选择，失败才回落截屏
//   为什么值得单独一条路：截屏只能按"播放进度"一帧一截，3 帧就全挤在开头 4 秒；
//   走流可以按总时长均分、还能把每帧吸附到画面切镜处，9 帧也只是 9 次本地 ffmpeg 调用。
async function streamFrames({ src, count, auto, dir, tag }) {
  mkdirSync(dir, { recursive: true })
  const duration = Number(src.duration) || 0
  if (!(duration > 0.5)) return null
  // 没有 ffmpeg 就别走这条道了，直接让上层退回截屏 —— 别在下面白等一堆超时
  if (!ffmpegReady()) return null

  // 帧数：auto 是按片长算的 —— 平均每 3 秒看一格，落在 6~16 帧之间。
  //   为什么要自动：以前固定 3 帧，3 分钟的片子等于每 60 秒才看一眼，中间全瞎；
  //   现在短视频给 6 帧、11 秒给 6 帧、3 分钟给 16 帧，格子数上限 16（4x4），再多就看不清了。
  const n = auto
    ? Math.min(16, Math.max(6, Math.round(duration / 3)))
    : Math.min(16, Math.max(1, Number(count) || 3))

  // 短的就搬到本地（-c copy 只搬家不解码，几秒就完）；长视频直接读 URL，
  // 不占盘、也不用等下载 —— 但每抽一帧都要重新连一次 CDN，所以只在长片时用。
  let input = src.url
  let localFile = ''
  if (duration <= 180) {
    localFile = await fetchTo(src.url, path.join(dir, 'src.mp4'))
    if (localFile) input = localFile
  }

  // 画面变化点：阈值逐级放宽（讲解类视频画面太平，0.3 经常一个都检不出）
  let scenes = []
  try {
    for (const th of [0.3, 0.15, 0.08]) {
      scenes = await sceneTimes(input, th)
      if (scenes.length >= n) break
    }
  } catch {}

  const { times, how } = pickTimes(duration, n, scenes)
  const cols = n <= 4 ? 2 : n <= 9 ? 3 : 4
  const g = await grabAndTile({ src: input, times, outDir: dir, tag, cols })
  try { if (localFile && statSync(localFile).size > 0) rmSync(localFile, { force: true }) } catch {}
  if (!g?.files?.length) return null

  return {
    dir,
    files: g.files,
    framesTimed: g.files.map((f, i) => ({ file: f, at: Math.round(Number(times[i] || 0) * 10) / 10 })),
    intervalMs: Math.round((duration / n) * 1000),
    duration: Math.round(duration * 10) / 10,
    sheet: g.sheet || '',
    cols: g.cols,
    rows: g.rows,
    how,
    mode: 'stream',
  }
}

export async function captureFrames(tab, awemeId, opts = {}) {
  // count 传 'auto' 表示按片长自己算帧数（短视频少、长视频多，见 streamFrames）
  const auto = opts.count === 'auto'
  const count = auto ? 9 : Math.max(0, Math.min(16, Number(opts.count ?? 3)))
  const intervalMs = Math.max(200, Number(opts.intervalMs ?? opts.gapMs ?? 1800))
  const quality = Math.max(40, Math.min(95, Number(opts.quality ?? 80)))
  const dir = opts.dir || path.join(os.homedir(), '.dsh', 'whale-frames', String(awemeId).slice(0, 32))
  if (!count) return { dir, files: [], framesTimed: [], intervalMs, duration: 0 }
  if (!tab?.ws) await tab.connect() // 防御：外面传进来的 tab 可能还没连调试通道

  // ── ① 优先走视频流（2026-12-23 改）──────────────────────────────
  //   页面里 video.currentSrc 是完整 mp4 直链，ffmpeg 能直接读 →
  //   按时间点精确定位、能覆盖全片、还能拼成一张九宫格。
  //   拿不到直链（MSE blob / 还没加载完 / 没装 ffmpeg）就往下走截屏兜底。
  try {
    const src = await videoSrc(tab)
    if (src?.url && src.duration > 0.5) {
      const r = await streamFrames({ src, count, auto, dir, tag: String(awemeId).slice(0, 16) })
      if (r?.files?.length) return r
    }
  } catch (e) { if (process.env.WHALE_DEBUG) console.error('[captureFrames/stream]', e && e.message) }

  mkdirSync(dir, { recursive: true })

  // 视频被暂停的话先让它播起来，不然抽到的几帧是一模一样的
  // 顺带归零：有的页面会从中途开始播，不归零就抽不到开头
  try {
    await tab.evalJS(`(() => {
      const v = document.querySelector('video');
      if (!v) return 0;
      try { v.muted = true } catch {}
      try { if (v.currentTime > 0.5) v.currentTime = 0 } catch {}
      if (v.paused) { try { v.play().catch(() => {}) } catch {} }
      return 1;
    })()`)
  } catch {}
  // 等它真的播起来（最多 4 秒），否则第一帧拍到的是还没开始播的页面外壳
  for (let k = 0; k < 20; k += 1) {
    await sleep(200)
    let ready = false
    try {
      ready = await tab.evalJS(`(() => { const v = document.querySelector('video'); return !!(v && v.readyState >= 2 && v.currentTime > 0.15) })()`)
    } catch {}
    if (ready) break
  }

  const files = []
  const framesTimed = []
  // 先探一次拿总时长 —— 有了它才能把抽帧点均分到全片
  let duration = 0
  try {
    const r0 = await tab.evalJS(VIDEO_PROBE_SNIPPET)
    duration = Number(r0?.dur || 0) || 0
  } catch {}

  for (let i = 0; i < count; i += 1) {
    // 有总时长就「seek 到指定时间再截」，不再靠「播放到哪算哪」：
    //   实测抖音播放器会循环，老写法截 9 张拿到的时间戳是 0.5/2.4/…/10/1.3/3.2（乱序），
    //   timeline 全错，而且实际只看了开头几秒。seek 过去才真的覆盖全片。
    let want = null
    if (duration > 0.5) {
      want = Math.min(duration - 0.15, ((i + 0.5) * duration) / count)
      try {
        await tab.evalJS(`(() => { const v = document.querySelector('video'); if (!v) return 0;
          try { v.pause() } catch {}
          try { v.currentTime = ${Number(want).toFixed(2)} } catch {}
          return 1 })()`)
        for (let k = 0; k < 25; k += 1) {
          await sleep(60)
          const ok = await tab.evalJS(`(() => { const v = document.querySelector('video'); return !!(v && !v.seeking && v.readyState >= 2) })()`)
          if (ok) break
        }
        await sleep(120) // 给解码器一点时间把这一帧画出来
      } catch {
        want = null
      }
    } else {
      await sleep(i === 0 ? 350 : intervalMs)
    }
    let clip = null
    let at = want == null ? 0 : want
    try {
      const r = await tab.evalJS(VIDEO_PROBE_SNIPPET)
      if (r && r.w > 80 && r.h > 80) {
        clip = { x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.w, height: r.h, scale: 1 }
      }
      if (r) {
        if (want == null) at = Math.max(0, Number(r.t || 0))
        duration = Number(r.dur || 0) || duration
      }
    } catch {}
    const params = { format: 'jpeg', quality }
    if (clip) params.clip = clip
    let buf
    try {
      const s = await tab.send('Page.captureScreenshot', params)
      buf = Buffer.from(s.data, 'base64')
    } catch {
      // clip 越界（比如窗口被缩放）时退回整屏
      const s = await tab.send('Page.captureScreenshot', { format: 'jpeg', quality })
      buf = Buffer.from(s.data, 'base64')
    }
    const p = path.join(dir, `frame-${String(i + 1).padStart(2, '0')}.jpg`)
    writeFileSync(p, buf)
    files.push(p)
    framesTimed.push({ file: p, at: Math.round(at * 10) / 10 })
  }
  return { dir, files, framesTimed, intervalMs, duration: Math.round(duration * 10) / 10, sheet: '', mode: 'screenshot' }
}
