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
import { detectRisk } from './guard.js'

export const SELF_URL = 'https://www.douyin.com/user/self?showTab=post'
export const STATE_FILE = (process.env.USERPROFILE || process.env.HOME || '.') + '\\.dsh\\douyin-my-comments.json'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const videoUrl = (id) => `https://www.douyin.com/video/${id}`

// 评论区解析（在页面里跑）
// ⚠ 2026-12-24 实测纠正一个大坑：`[data-e2e="comment-item"]` 是**嵌套**的 ——
//   一条评论下的回复（楼中楼）也是 comment-item，但它是父楼 comment-item 的子节点。
//   原来用 querySelectorAll 全取，等于把子回复当成独立顶层评论：
//     ① 数量虚高；② 更严重 —— 她自己的回复会被当成「别人给她留的新评论」，
//     下一轮巡检又去回一遍自己的回复，来回套娃。
//   现在的口径：只有「没有 comment-item 祖先」的才算顶层评论，
//   子回复从父楼的 DOM 里直接读（顺带不用再点「展开N条回复」也能拿到已渲染的那些）。
const PARSE_COMMENTS = (limit) => `(() => {
  const all = [...document.querySelectorAll('[data-e2e="comment-item"]')];
  const tops = all.filter((el) => {
    const p = el.parentElement;
    return !(p && p.closest && p.closest('[data-e2e="comment-item"]'));
  });
  const isTime = (s) => {
    if (!/·/.test(s)) return /^(刚刚|\\d+分钟前|昨天|前天)$/.test(s);
    const head = s.split('·')[0];
    return /前$/.test(head) || /^\\d{1,4}[-\\/]\\d{1,2}/.test(head) || /^(刚刚|昨天|前天)/.test(head);
  };
  const isJunk = (s) => ['...', '展开', '收起', '分享', '回复', '作者', '置顶', '删除', '举报'].includes(s) || /^\\d+$/.test(s);
  // ⚠ 不能 cloneNode 出去读 innerText：脱离文档的节点没有布局，innerText 不按行分，
  //   会把「作者 正文 时间 点赞 回复」全糊成一行（12-24 实测踩到）。
  //   正确做法：留在原位读 innerText，再把每条子回复自己那段文字从里面抠掉。
  const parseTxt = (txt) => {
    const lines = String(txt || '').split('\\n').map((s) => s.trim()).filter(Boolean);
    const author = (lines[0] || '').slice(0, 40);
    const rest = lines.slice(1);
    const tIdx = rest.findIndex(isTime);
    const bodyLines = (tIdx >= 0 ? rest.slice(0, tIdx) : rest).filter((s) => !isJunk(s));
    const tail = tIdx >= 0 ? rest.slice(tIdx + 1) : [];
    return {
      author,
      text: bodyLines.join(' ').slice(0, 300) || '[表情/图片评论]',
      time: tIdx >= 0 ? rest[tIdx].replace('/', '-') : '',
      likes: tail.find((s) => /^\\d+$/.test(s)) || '',
      isAuthor: lines.slice(0, 3).includes('作者'),
    };
  };
  const childOf = (el) => [...el.querySelectorAll('[data-e2e="comment-item"]')].filter((c) => {
    const p = c.parentElement;
    return p && p.closest && p.closest('[data-e2e="comment-item"]') === el;
  });
  const list = tops.slice(0, ${limit}).map((el, i) => {
    const kids = childOf(el);
    let own = el.innerText || '';
    for (const c of kids) {
      const t = c.innerText || '';
      if (t) own = own.replace(t, '');
    }
    const base = parseTxt(own);
    const em = own.match(/展开\\s*(\\d+)\\s*条回复/);
    return {
      index: i,
      ...base,
      expandN: em ? Number(em[1]) : 0,
      floorChildren: kids.map((c) => parseTxt(c.innerText || '')),
    };
  });
  return { count: list.length, list, rawTotal: all.length };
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

/** 读某条作品的评论
 * @param {{floors?:boolean, maxFloors?:number}} opts
 *   floors=true → 把「展开N条回复」点开，楼里的子评论挂在父楼的 floorChildren 上
 *   （默认 false：只看顶层，快；开了会慢一些，每展开一个楼多等 2.6 秒）
 */
export async function readComments(tab, id, perPost = 20, opts = {}) {
  await tab.goto(videoUrl(id), 7000)
  // 2026-12-24：必须把这个标签页提到最前台。
  //   实测：Edge 窗口在后台时抖音的评论区会一直停在「加载中」，一条都读不出来
  //   （它不是风控，就是被浏览器的后台节流卡住了），一 bringToFront 立刻出评论。
  try { await tab.send('Page.bringToFront') } catch {}
  await sleep(1200)

  await tab.evalJS(`(() => { const n = document.querySelector('[data-e2e="comment-list"]'); if (n) n.scrollIntoView({ block: 'center' }); return true })()`)

  // 轮询等评论真的渲染出来（最多约 14 秒），顺便盯着有没有弹验证码
  let risk0 = { blocked: false, words: [] }
  let itemN = 0
  for (let i = 0; i < 7; i++) {
    await sleep(2000)
    risk0 = await detectRisk(tab)
    if (risk0.blocked) return { count: 0, list: [], blocked: true, riskWords: risk0.words }
    const s = await tab.evalJS(`(() => {
      const l = document.querySelector('[data-e2e="comment-list"]');
      if (l) l.scrollTop = l.scrollHeight;
      return {
        n: document.querySelectorAll('[data-e2e="comment-item"]').length,
        empty: !!(l && /暂无评论|暂时没有更多评论|还没有评论/.test(l.innerText || '')) && !document.querySelector('[data-e2e="comment-item"]'),
      };
    })()`)
    itemN = Number(s?.n || 0)
    if (itemN > 0) break
    // 出现「暂无评论」也说明确实没有，不用再等
    if (s?.empty) break
  }

  if (opts.floors) {
    const r = await expandFloors(tab, { maxFloors: Number(opts.maxFloors ?? 3), perFloor: Number(opts.perFloor ?? 8), limit: Math.max(120, perPost) })
    const risk1 = await detectRisk(tab)
    return { ...(r ?? { count: 0, list: [] }), blocked: risk1.blocked, riskWords: risk1.words, waitedItems: itemN }
  }
  const got = await tab.evalJS(PARSE_COMMENTS(perPost))
  const risk1 = await detectRisk(tab)
  return { ...(got ?? { count: 0, list: [] }), blocked: risk1.blocked, riskWords: risk1.words, waitedItems: itemN }
}

// ── 楼中楼（2026-12-23）────────────────────────────────────────────────
// 实测真相（别人的视频 7690165032037960987 上验的）：
//   点开「展开16条回复」之后，子评论不是嵌在父楼里面，
//   而是作为**平级的独立 comment-item 插在父楼紧后面**：
//     父楼 [1]  →  子评论落到 [2][3][4]，父楼自己不动、DOM 也不变。
//   所以「这条子评论属于哪个楼」只能靠位置推 ——
//   必须**一次只展开一个楼、展开完立刻把新增的收走**，不能一口气全点开 ✗
// 另一个坑：「展开N条回复」用 JS 的 el.click() 就有效 ✓，
//   但同一条评论下面的「回复」按钮完全相反，必须真实鼠标事件。
//   两者机制不同，别混着用。
const CLICK_FLOOR = (author, head) => `(() => {
  const items = [...document.querySelectorAll('[data-e2e="comment-item"]')].filter((el) => {
    const p = el.parentElement;
    return !(p && p.closest && p.closest('[data-e2e="comment-item"]'));
  });
  const A = ${JSON.stringify(String(author || ''))};
  const H = ${JSON.stringify(String(head || '').slice(0, 24))};
  for (const el of items) {
    const txt = el.innerText || '';
    const lines = txt.split('\\n').map((s) => s.trim()).filter(Boolean);
    if (A && lines[0] !== A) continue;
    if (H && !txt.includes(H)) continue;
    const btn = [...el.querySelectorAll('*')].find((n) => n.children.length === 0 && /^展开\\s*\\d+\\s*条回复$/.test((n.innerText || '').trim()));
    if (!btn) return { ok: false, why: '这条下面没有「展开N条回复」按钮了' };
    btn.scrollIntoView({ block: 'center' });
    btn.click();
    return { ok: true, label: (btn.innerText || '').trim() };
  }
  return { ok: false, why: '没定位到这条评论（可能已滚出视口）' };
})()`

/**
 * 把评论区的「楼」一个个点开，并把子评论挂到各自的楼上
 * @param {{maxFloors?:number, perFloor?:number, limit?:number}} opts
 *   maxFloors 最多展开几个楼（每展开一个要等 2.6 秒，太多了慢）
 *   perFloor  每个楼最多收几条子评论
 * @returns {{count:number, roots:Array, floorCount:number}}
 *   roots 是「顶层评论」，楼里带 floorChildren；
 *   子评论已经从 roots 里摘出去了，不会被当成独立评论再回一遍
 */
export async function expandFloors(tab, { maxFloors = 3, perFloor = 8, limit = 200 } = {}) {
  // ⚠️ 三次抓取必须用**完全相同**的 limit：
  //   第一次实测就踩了坑 —— base 用 30、展开后用 56，
  //   结果第 31~45 条（本来就是独立的顶层评论）被当成「新冒出来的子评论」挂到楼上 ✗
  const key = (c) => `${c.author}|${String(c.text || '').slice(0, 24)}`
  const base = await tab.evalJS(PARSE_COMMENTS(limit))
  const list = base?.list ?? []
  const known = new Set(list.map(key))
  const childKeys = new Set()

  const floors = list.filter((c) => c.expandN > 0).slice(0, maxFloors)
  for (const f of floors) {
    const r = await tab.evalJS(CLICK_FLOOR(f.author, f.text))
    if (!r?.ok) { f.floorError = r?.why || '点击失败'; f.floorChildren = []; continue }
    await sleep(2600)
    const cur = (await tab.evalJS(PARSE_COMMENTS(limit)))?.list ?? []
    const added = cur.filter((c) => !known.has(key(c)))
    f.floorChildren = []
    for (const c of added) {
      known.add(key(c))
      if (f.floorChildren.length >= perFloor) break
      childKeys.add(key(c))
      f.floorChildren.push({ author: c.author, text: c.text, time: c.time, likes: c.likes })
    }
  }

  // 重扫一次拿最新全量，把子评论从顶层列表里摘出去
  const fin = (await tab.evalJS(PARSE_COMMENTS(limit)))?.list ?? []
  const roots = fin.filter((c) => !childKeys.has(key(c))).map((c) => {
    const f = floors.find((x) => x.author === c.author && String(x.text || '').slice(0, 40) === String(c.text || '').slice(0, 40))
    return f ? { ...c, floorChildren: f.floorChildren ?? [], floorError: f.floorError } : c
  })
  return { count: fin.length, list: roots, floorCount: floors.length }
}

/** 真实鼠标点击（React 的「回复」只认真实事件） */export async function realClick(tab, x, y) {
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
    // 只认顶层评论（没有 comment-item 祖先的那些），跟 PARSE_COMMENTS 的 index 口径一致
    const items = [...document.querySelectorAll('[data-e2e="comment-item"]')].filter((el) => {
      const p = el.parentElement;
      return !(p && p.closest && p.closest('[data-e2e="comment-item"]'));
    });
    const childOf = (el) => [...el.querySelectorAll('[data-e2e="comment-item"]')].filter((c) => {
      const p = c.parentElement;
      return p && p.closest && p.closest('[data-e2e="comment-item"]') === el;
    });
    // 一条评论「自己说的那段话」：把子回复的文字抠掉再拼回去
    const ownText = (el) => {
      let own = el.innerText || '';
      const kids = childOf(el);
      for (const c of kids) { const t = c.innerText || ''; if (t) own = own.split(t).join(''); }
      return own;
    };
    let target = null;
    const idx = ${Number.isInteger(index) ? Number(index) : -1};
    const kw = ${JSON.stringify(String(match || ''))};
    if (idx >= 0) target = items[idx] || null;
    if (!target && kw) {
      // ① 先只比顶层自己的话（否则父楼的 innerText 里混着所有子回复，match 一定先命中父楼，
      //    结果「回复楼里某个人」变成「回复楼主」，对不上人）
      for (const el of items) if (ownText(el).includes(kw)) { target = el; break }
      // ② 顶层没命中，再去子回复里找 —— 命中了就回复那一层的具体那个人
      if (!target) {
        for (const el of items) {
          for (const c of childOf(el)) if ((c.innerText || '').includes(kw)) { target = c; break }
          if (target) break
        }
      }
    }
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

  // ⭐ 2026-12-24：只检查「焦点在某个 Draft 编辑器里」是不够的 ——
  //   底部主评论框也是 .public-DraftEditor-content，两者分不出来。
  //   实测（她自己的作品 7721321114990923058，评论「期待第二期…」那条）：
  //     点「回复」之后页面会出现「回复@雷残霜」这行字，焦点落在一个独立的编辑器上，
  //     它**不在** .comment-input-inner-container 里面。
  //   所以现在要求「既聚焦、又看到 回复@某人」才算真进了回复模式；
  //   只聚焦不算 —— 宁可报错不发，也不能把字填进主框、发成一条新评论。
  const st = await checkReplyMode(tab)
  if (!st.focused) {
    return { ok: false, focused: false, replyMode: false, before: pos.before, why: '点了「回复」但输入框没起来（可能被弹窗挡住或页面还没加载完）' }
  }
  if (!st.replyMode) {
    return { ok: false, focused: true, replyMode: false, before: pos.before, why: st.inMainBox
      ? '点完「回复」后焦点还停在底部「发新评论」的框上，没进回复模式（这样发出去就是一条新主评论，所以不发）'
      : '输入框起来了但没进「回复某人」的模式（发了会变成新主评论，所以不发）' }
  }
  if (!st.textMark) {
    return { ok: false, focused: true, replyMode: true, before: pos.before, why: '页面上没出现「回复@某人」这行字，不敢确认是在回某个人，所以不发' }
  }
  return { ok: true, focused: true, replyMode: true, atWho: st.atWho, before: pos.before, why: '' }
}

/**
 * 现在是不是「在回复某条评论」的状态
 * 判据（2026-12-24 实测，踩过两次坑）：
 *   ① 主评论框和回复框都是 .public-DraftEditor-content，class 一模一样，靠 class 分不出来；
 *   ② `.comment-input-inner-container` 也不止一个 —— 回复框外面也套了一个同名容器，
 *      所以「在不在这个容器里」是错的判据（一开始就这么写，结果每次都被判成在主框）；
 *   ③ 真正的区别是位置：**底部贴边那个容器**才是「发新评论」的主框（实测容器 top≈792，窗口高 808），
 *      回复框嵌在评论区里（top≈511）。
 *   所以：焦点元素落在「底部那个容器」里 = 主评论框；否则 = 回复框。
 *   另：刚点完「回复」时页面会出现「回复@某人」，一打字就消失，只能用来确认「刚进过回复模式」。
 * @returns {{focused:boolean, replyMode:boolean, inMainBox:boolean, textMark:boolean, atWho:string, rect:object|null}}
 */
export async function checkReplyMode(tab) {
  try {
    const r = await tab.evalJS(`(() => {
      const ae = document.activeElement;
      const isEditor = !!(ae && (ae.isContentEditable
        || ae.tagName === 'TEXTAREA'
        || (ae.closest && ae.closest('.public-DraftEditor-content'))
        || (ae.getAttribute && ae.getAttribute('contenteditable') === 'true')));
      // 底部贴边的那个 comment-input-inner-container 才是主评论框
      let inMainBox = false;
      let rect = null;
      if (ae && ae.getBoundingClientRect) {
        const b = ae.getBoundingClientRect();
        rect = { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) };
        const ctrs = [...document.querySelectorAll('.comment-input-inner-container')];
        const bottom = ctrs.find((c) => c.getBoundingClientRect().top > window.innerHeight * 0.7);
        inMainBox = !!(bottom && bottom.contains(ae));
        if (!bottom && b.top > window.innerHeight * 0.85) inMainBox = true;
      }
      const body = document.body ? (document.body.innerText || '') : '';
      const m = body.match(/回复\\s*@\\s*([^\\s|]{1,24})/);
      return { focused: isEditor, inMainBox, rect, atWho: m ? m[1] : '', textMark: !!m };
    })()`)
    const focused = !!r?.focused
    const inMainBox = !!r?.inMainBox
    return {
      focused,
      inMainBox,
      replyMode: focused && !inMainBox,
      textMark: !!r?.textMark,
      atWho: r?.atWho || '',
      rect: r?.rect || null,
    }
  } catch {
    return { focused: false, replyMode: false, inMainBox: false, textMark: false, atWho: '', rect: null }
  }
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
