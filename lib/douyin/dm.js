// dsh-whale-cj / 抖音私信（读会话、读消息、发消息）
// 2026-12-23 新建。和 B 站 dm-await 那套不同：抖音私信是网页里的一个浮层，没有开放接口，
// 只能在真实 Edge 里点开消息面板，一个个会话看。
//
// 实测结构（2026-12-23）：
//   消息入口     [data-e2e="im-entry"]（右上角铃铛右边）
//   面板         [data-e2e="im-dialog"]
//   会话条       [data-e2e="conversation-item"]   文本形如「昵称 | 刚刚 | 1」
//   消息气泡     [data-e2e="msg-item-content"]
//   输入框       [data-e2e="msg-input"] .editor-kit-container（contenteditable）
//   发送按钮     .messageMsgInputinputAction（图标，无文字）
//
// 关键坑：
//   1) 输入框是字节自研 editor-kit，直接改 innerText / dispatchEvent 无效 ✗
//      必须真实点击聚焦，再用 CDP 的 Input.insertText 上屏 ✓
//   2) 会话项要用真实鼠标点，JS click() 打不开对话 ✗
//   3) 面板不会自己开，每次都要点一下右上角入口 ✓

import { ensureBrowser, openOrFind } from './cdp.js'

export const HOME_URL = 'https://www.douyin.com/jingxuan'
export const STATE_FILE = (process.env.USERPROFILE || process.env.HOME || '.') + '\\.dsh\\douyin-dm-state.json'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function realClick(tab, x, y) {
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
  await sleep(140)
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
  await sleep(80)
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}

/** 打开消息面板（已经开着就不重复点） */
export async function ensurePanel(tab) {
  // 2026-12-23 真机踩出来的两条硬规矩（都是实测算出来的，不是猜的）：
  //   ① 标签页在后台时 CSS 过渡不跑 → 面板宽度有了、但停在「滑出屏幕外」的位置
  //      （实测 im-dialog 宽 336、left = 视口右边缘，会话项 rect 是 (0,0)）→ 必须先 bringToFront
  //   ② 首页（/jingxuan）点消息按钮压根没反应（面板始终 0×0）；视频详情页才真的能弹出来
  //      → 首页失败就切到一条视频页重试
  //   老判断是「DOM 里有没有 conversation-item」，抖音预渲染了所以永远为真 → 误判已打开 ✗
  try { await tab.send('Page.bringToFront') } catch {}

  const IN_VIEW = `(() => {
    const d = document.querySelector('[data-e2e="im-dialog"]');
    if (!d) return false;
    const r = d.getBoundingClientRect();
    return r.width > 50 && r.height > 50 && r.left >= 0 && r.right <= window.innerWidth + 2;
  })()`

  const clickEntry = async (tries = 3) => {
    for (let i = 0; i < tries; i += 1) {
      const pos = await tab.evalJS(`(() => {
        const el = document.querySelector('[data-e2e="im-entry"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return null;
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), badge: (el.innerText || '').trim() };
      })()`)
      if (pos) {
        await realClick(tab, pos.x, pos.y)
        await sleep(3000)
        return pos
      }
      // 刚导航过来的话右上角那排按钮还没渲染出来，等一会儿再找
      await sleep(1500)
    }
    return null
  }

  if (await tab.evalJS(IN_VIEW)) return { ok: true, already: true }

  let pos = await clickEntry()
  if (!pos) return { ok: false, why: '页面上没找到消息入口（右上角铃铛图标），可能没登录或改版了' }
  if (await tab.evalJS(IN_VIEW)) return { ok: true, badge: pos.badge }

  // 首页弹不出来 → 借一条视频详情页再试
  const vid = await tab.evalJS(`(() => {
    const a = document.querySelector('a[href*="/video/"]');
    const m = a ? String(a.getAttribute('href') || '').match(/video\\/(\\d{10,})/) : null;
    return m ? m[1] : '';
  })()`)
  if (vid) {
    await tab.goto('https://www.douyin.com/video/' + vid, 9000)
    await sleep(2500)
    try { await tab.send('Page.bringToFront') } catch {}
    pos = await clickEntry()
    if (pos && (await tab.evalJS(IN_VIEW))) return { ok: true, badge: pos.badge, switchedToVideo: vid }
  }
  return { ok: false, why: '点了消息入口但面板没滑出来（可能被验证拦了，或者窗口太窄）' }
}

/**
 * 会话列表
 * @returns [{ index, name, preview, time, unread, x, y }]
 */
export async function listConversations(tab, { open = true } = {}) {
  if (open) {
    const p = await ensurePanel(tab)
    if (!p.ok) return { ok: false, why: p.why, items: [] }
  }
  const items = await tab.evalJS(`(() => {
    return [...document.querySelectorAll('[data-e2e="conversation-item"]')].map((el, i) => {
      const r = el.getBoundingClientRect();
      const pick = (sel) => { const n = el.querySelector(sel); return n ? (n.innerText || '').trim() : ''; };
      // 2026-12-23 修：这个列表是 inline 布局，innerText 会把「昵称+时间+未读」粘成一串
      //   （实测一个会话的 innerText 是 "乚13:241"）→ 名字必须按子节点取，不能信 first line ✗
      const name = pick('.conversationConversationItemtitle');
      const time = pick('.ConversationItemTagNextToTitletimeStr');
      const preview = pick('.ConversationItemHinttextBox');
      const lines = (el.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
      const num = lines.find((s) => /^\\d+$/.test(s));
      return {
        index: i,
        name: name || (lines[0] || ''),
        preview,
        time,
        unread: num ? Number(num) : 0,
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      };
    });
  })()`)
  return { ok: true, items: items || [] }
}

/** 点开某个会话（按序号或昵称） */
export async function openConversation(tab, { index = 0, name = '' } = {}) {
  const list = await listConversations(tab)
  if (!list.ok) return { ok: false, why: list.why }
  let target = null
  if (name) target = list.items.find((c) => c.name.includes(name))
  if (!target) target = list.items[index] || null
  if (!target) return { ok: false, why: '没有这个会话', items: list.items }

  await realClick(tab, target.x, target.y)
  await sleep(2200)
  const opened = await tab.evalJS(`!!document.querySelector('[data-e2e="msg-item-content"], [data-e2e="msg-input"]')`)
  return { ok: opened, name: target.name, why: opened ? '' : '点了会话但对话区没打开' }
}

/** 读当前会话的消息（从早到晚） */
export async function readMessages(tab, limit = 40) {
  const got = await tab.evalJS(`(() => {
    const list = document.querySelector('.messageMessageListlist') || document.querySelector('[data-e2e="im-dialog"]') || document;
    const box = list.getBoundingClientRect();
    const mid = (box.left + box.right) / 2;
    const rows = [...document.querySelectorAll('[data-e2e="msg-item-content"]')];
    return rows.slice(-${limit}).map((el) => {
      const r = el.getBoundingClientRect();
      const text = (el.innerText || '').replace(/\\n+/g, ' ').trim();
      const cls = String(el.className);
      const center = (r.left + r.right) / 2;
      const sys = /hideAvatar/.test(cls) && Math.abs(center - mid) < 40;
      return {
        side: sys ? 'system' : (center > mid ? 'me' : 'them'),
        text: text.slice(0, 400),
        cls: cls.slice(0, 120),
        time: '',
      };
    });
  })()`)
  return Array.isArray(got) ? got : []
}

/** 当前输入框里有什么 */
export async function readInput(tab) {
  // 2026-12-23 修：原来用 innerText，但这是个富文本编辑器（ace-line 分行），
  //   一行字太长会自动折行、innerText 里就混进假换行 → 误判成"有多行内容"。
  //   改用 textContent，它只反映真实字符，并滤掉零宽字符。
  return await tab.evalJS(`(() => {
    const ed = document.querySelector('[data-e2e="msg-input"] .editor-kit-container') || document.querySelector('[data-e2e="msg-input"] [contenteditable="true"]');
    return ed ? String(ed.textContent || '').replace(/[\\u200b-\\u200d\\ufeff]/g, '').trim() : '';
  })()`)
}

/** 把话填进输入框（不发送） */
export async function typeMessage(tab, text) {
  const box = await tab.evalJS(`(() => {
    const ed = document.querySelector('[data-e2e="msg-input"] .editor-kit-container') || document.querySelector('[data-e2e="msg-input"] [contenteditable="true"]');
    if (!ed) return null;
    const r = ed.getBoundingClientRect();
    return { x: Math.round(r.left + Math.min(60, r.width / 2)), y: Math.round(r.top + r.height / 2) };
  })()`)
  if (!box) return { ok: false, why: '没找到私信输入框' }

  await realClick(tab, box.x, box.y)
  await sleep(400)
  await tab.send('Input.insertText', { text: String(text) })
  await sleep(600)

  const now = await readInput(tab)
  return { ok: !!now, text: now, why: now ? '' : '填了但输入框还是空的' }
}

/** 发送（真机实测：抖音私信输入框旁边那个「发送」按钮点了没反应，按回车才真的发出去） */
export async function sendMessage(tab) {
  const box = await tab.evalJS(`(() => {
    const el = document.querySelector('[data-e2e="msg-input"] .editor-kit-container') || document.querySelector('[data-e2e="msg-input"] [contenteditable="true"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) };
  })()`)
  if (!box) return { ok: false, why: '没找到私信输入框' }

  await realClick(tab, box.x, box.y)
  await sleep(300)
  for (const t of ['keyDown', 'char', 'keyUp']) {
    await tab.send('Input.dispatchKeyEvent', {
      type: t,
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      text: t === 'char' ? '\r' : undefined,
    })
    await sleep(80)
  }
  await sleep(1800)
  const left = await readInput(tab)
  const sent = !left
  return { ok: sent, why: sent ? '' : '按了回车但输入框还有内容，可能没发出去' }
}

/** 清空输入框（不发送） */
export async function clearInput(tab) {
  // 2026-12-23 实测：这是字节的 ace 富文本编辑器，Ctrl+A 压根选不中里面的字
  //   （连按 3 轮 Ctrl+A + Backspace + Delete，一个字都没删掉）→ 必须用 execCommand 全选删除
  const box = await tab.evalJS(`(() => {
    const ed = document.querySelector('[data-e2e="msg-input"] .editor-kit-container');
    if (!ed) return null;
    const r = ed.getBoundingClientRect();
    return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) };
  })()`)
  if (!box) return { ok: false }
  await realClick(tab, box.x, box.y)
  await sleep(300)
  await tab.evalJS(`(() => {
    const ed = document.querySelector('[data-e2e="msg-input"] .editor-kit-container');
    if (!ed) return false;
    ed.focus();
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    return true;
  })()`)
  await sleep(400)
  return { ok: !(await readInput(tab)) }
}

/** 已读记录（会话名 + 正文前 30 字 为键） */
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

/** 备好浏览器 + 停在抖音首页 */
export async function openDouyinTab() {
  await ensureBrowser()
  const tab = await openOrFind(HOME_URL)
  await tab.connect()
  // 2026-12-23：后台标签页里 CSS 过渡不跑，面板会停在屏幕外 → 操作前先拉到前台
  try { await tab.send('Page.bringToFront') } catch {}
  return tab
}
