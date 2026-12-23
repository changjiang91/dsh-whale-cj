// dsh-whale-cj / 抖音：她自己作品下面的评论（读 + 回复）
// 2026-12-23 新建。
// 跟「她去别人视频下评论」完全相反的一件事：
//   这里是别人在她的作品里留言，她要不要回、回什么。
// 抽成独立模块是为了让 tools.js（手动调用）和 scheduler.js（自动巡检）共用同一套页面逻辑。
//
// 实测要点（2026-12-23）：
//   1) 评论区钩子 [data-e2e="comment-list"] / [data-e2e="comment-item"] 稳定
//   2) 评论块 innerText 行序：昵称 / "..." / 正文 / "14小时前·辽宁" / 点赞数 / 分享 / 回复
//   3) 「回复」按钮是 React 合成事件，el.click() 无效 ✗ ——
//      必须用真实鼠标事件 Input.dispatchMouseEvent 点，输入框才会进「回复@某人」模式 ✓
//   4) 点进回复模式后输入框是 .public-DraftEditor-content（Draft.js），
//      用完 page.js 的 typeComment / clearCommentBox / readBoxValue 即可

import { ensureBrowser, openOrFind } from './cdp.js'

export const SELF_URL = 'https://www.douyin.com/user/self?showTab=post'
export const STATE_FILE = (process.env.USERPROFILE || process.env.HOME || '.') + '\\.dsh\\douyin-my-comments.json'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const videoUrl = (id) => `https://www.douyin.com/video/${id}`

// 评论区解析（在页面里跑）
const PARSE_COMMENTS = (limit) => `(() => {
  const items = [...document.querySelectorAll('[data-e2e="comment-item"]')].slice(0, ${limit});
  const isTime = (s) => {
    if (!/·/.test(s)) return /^(刚刚|\\d+分钟前|昨天|前天)$/.test(s);
    const head = s.split('·')[0];
    return /前$/.test(head) || /^\\d{1,4}[-\\/]\\d{1,2}/.test(head) || /^(刚刚|昨天|前天)/.test(head);
  };
  const isJunk = (s) => ['...', '展开', '收起', '分享', '回复', '作者', '置顶', '删除', '举报'].includes(s) || /^\\d+$/.test(s);
  const list = items.map((el, i) => {
    const lines = (el.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
    const author = (lines[0] || '').slice(0, 40);
    const rest = lines.slice(1);
    const tIdx = rest.findIndex(isTime);
    const bodyLines = (tIdx >= 0 ? rest.slice(0, tIdx) : rest).filter((s) => !isJunk(s));
    const tail = tIdx >= 0 ? rest.slice(tIdx + 1) : [];
    return {
      index: i,
      author,
      text: bodyLines.join(' ').slice(0, 300) || '[表情/图片评论]',
      time: tIdx >= 0 ? rest[tIdx].replace('/', '-') : '',
      likes: tail.find((s) => /^\\d+$/.test(s)) || '',
      isAuthor: lines.slice(0, 3).includes('作者'),
    };
  });
  return { count: items.length, list };
})()`

/**
 * 她自己的作品列表
 * @param {number} limit 要几条；传 0 = 全部（一直往下滚到没有为止）
 */
export async function listMyPosts(tab, limit = 4) {
  await tab.goto(SELF_URL, 9000)
  const all = limit === 0
  // 抖音主页作品卡片是懒加载的：不滚下去，下面的作品根本不在 DOM 里
  const rounds = all ? 8 : Math.min(4, Math.max(1, Math.ceil(limit / 8)))
  for (let i = 0; i < rounds; i += 1) {
    await tab.evalJS('window.scrollBy(0, window.innerHeight * 0.85); true')
    await sleep(1200)
  }
  await tab.evalJS('window.scrollTo(0, 0); true')
  await sleep(500)

  const collect = (cap) => `(() => {
    const seen = new Map();
    // 只在「作品列表」容器里找，不能全页找：
    //   往下滚之后页面会混进推荐视频卡片，全页扫会把别人的视频算成她的作品（实测踩过）
    const root = document.querySelector('[data-e2e="user-post-list"]')
      || document.querySelector('[data-e2e="scroll-list"]')
      || document.querySelector('[data-e2e="user-detail"]')
      || document;
    [...root.querySelectorAll('a[href*="/video/"]')].forEach((a) => {
      const m = String(a.getAttribute('href') || '').match(/\\/video\\/(\\d{15,})/);
      if (!m) return;
      const id = m[1];
      if (seen.has(id)) return;
      let t = (a.getAttribute('title') || a.innerText || '').trim().replace(/\\n+/g, ' ');
      t = t.replace(/^\\d+\\s+/, '').slice(0, 80);
      seen.set(id, t);
    });
    const all = [...seen.entries()];
    return (${cap} > 0 ? all.slice(0, ${cap}) : all).map(([id, title]) => ({ id, title }));
  })()`

  const posts = await tab.evalJS(collect(limit))
  return Array.isArray(posts) ? posts : []
}

/** 读某条作品的评论 */
export async function readComments(tab, id, perPost = 20) {
  await tab.goto(videoUrl(id), 7000)
  await sleep(1700)
  await tab.evalJS(`(() => { const n = document.querySelector('[data-e2e="comment-list"]'); if (n) n.scrollIntoView({ block: 'center' }); return true })()`)
  await sleep(1400)
  const got = await tab.evalJS(PARSE_COMMENTS(perPost))
  return got ?? { count: 0, list: [] }
}

/** 真实鼠标点击（React 的「回复」只认真实事件） */
export async function realClick(tab, x, y) {
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
  await sleep(160)
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
  await sleep(90)
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}

/**
 * 打开某条评论的回复框（点「回复」→ 输入框进入「回复@某人」模式并聚焦）
 * @returns {{ok:boolean, why?:string, before?:string, focused?:boolean}}
 */
export async function openReplyBox(tab, { index = -1, match = '' } = {}) {
  const pos = await tab.evalJS(`(() => {
    const items = [...document.querySelectorAll('[data-e2e="comment-item"]')];
    let target = null;
    const idx = ${Number.isInteger(index) ? Number(index) : -1};
    const kw = ${JSON.stringify(String(match || ''))};
    if (idx >= 0) target = items[idx] || null;
    if (!target && kw) target = items.find((el) => (el.innerText || '').includes(kw)) || null;
    if (!target) return { ok: false, why: '没找到那条评论（索引越界或关键词没命中）', total: items.length };
    target.scrollIntoView({ block: 'center' });
    const before = (target.innerText || '').replace(/\\n+/g, ' | ').slice(0, 200);
    const replyBtn = [...target.querySelectorAll('span,div,a,button')].find((el) => (el.innerText || '').trim() === '回复');
    if (!replyBtn) return { ok: false, why: '这条评论下面没找到「回复」按钮', before, total: items.length };
    const r = replyBtn.getBoundingClientRect();
    return { ok: true, before, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`)

  if (!pos?.ok) return { ok: false, why: pos?.why || '定位失败', before: pos?.before }
  await realClick(tab, pos.x, pos.y)
  await sleep(1400)

  const st = await tab.evalJS(`(() => {
    const box = document.querySelector('.public-DraftEditor-content');
    const active = document.activeElement;
    return { focused: !!(box && (box === active || box.contains(active))) };
  })()`)
  return { ok: !!st?.focused, focused: !!st?.focused, before: pos.before, why: st?.focused ? '' : '点了「回复」但输入框没起来（可能被弹窗挡住或页面还没加载完）' }
}

/** 已读记录：key = videoId|author|正文前40字 */
export async function readSeen() {
  try {
    const fs = await import('node:fs')
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  } catch { return {} }
}

export async function writeSeen(o) {
  try {
    const fs = await import('node:fs')
    fs.mkdirSync(STATE_FILE.slice(0, STATE_FILE.lastIndexOf('\\')), { recursive: true })
    fs.writeFileSync(STATE_FILE, JSON.stringify(o, null, 2))
  } catch {}
}

/** 打开一个已连上调试端口的页面（确保浏览器起来了） */
export async function openDouyinTab() {
  await ensureBrowser()
  const tab = await openOrFind(SELF_URL)
  await tab.connect()
  return tab
}
