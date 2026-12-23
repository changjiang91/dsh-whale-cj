// 抖音专用浏览器通道：本机 Edge + 专属 profile（登录一次长期复用）+ CDP 驱动
// 与投稿插件（9355）分开，避免互相抢占窗口
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
]

export const EDGE = CANDIDATES.find((p) => p && existsSync(p)) || ''
export const PROFILE_DIR = path.join(os.homedir(), '.dsh', 'douyin-chrome')
export const PORT = Number(process.env.WHALE_FEED_CDP_PORT || 9366)
export const BASE = `http://127.0.0.1:${PORT}`

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function version() {
  try {
    const r = await fetch(`${BASE}/json/version`, { signal: AbortSignal.timeout(1500) })
    if (r.ok) return await r.json()
  } catch {
    // 没起来
  }
  return null
}

export async function ensureBrowser() {
  const up = await version()
  if (up) return up
  if (!EDGE) throw new Error('没找到 Edge，先装 Microsoft Edge')
  spawn(EDGE, [
    `--user-data-dir=${PROFILE_DIR}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-component-update',
    '--disable-sync',
    '--no-service-autorun',
    '--window-size=1360,900',
    'about:blank',
  ], { stdio: 'ignore', windowsHide: false, detached: true }).unref()
  const end = Date.now() + 30000
  while (Date.now() < end) {
    const v = await version()
    if (v) return v
    await sleep(400)
  }
  throw new Error(`Edge 调试端口 ${PORT} 没起来`)
}

export async function listTabs() {
  try {
    const r = await fetch(`${BASE}/json/list`, { signal: AbortSignal.timeout(3000) })
    return r.ok ? await r.json() : []
  } catch {
    return []
  }
}

// 找已开着的抖音页面，没有就新开一个
export async function openOrFind(url) {
  const tabs = (await listTabs()).filter((t) => t.type === 'page')
  const same = tabs.find((t) => t.url && t.url.startsWith(url.split('?')[0].slice(0, 40)))
  if (same) return new Tab(same.webSocketDebuggerUrl)
  let r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  if (!r.ok) r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`)
  if (!r.ok) throw new Error(`开新标签页失败：HTTP ${r.status}`)
  const tab = await r.json()
  return new Tab(tab.webSocketDebuggerUrl)
}

export async function openTab(url) {
  let r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  if (!r.ok) r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`)
  if (!r.ok) throw new Error(`开新标签页失败：HTTP ${r.status}`)
  const tab = await r.json()
  return new Tab(tab.webSocketDebuggerUrl)
}

export class Tab {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.seq = 0
    this.pending = new Map()
    this.listeners = new Map()   // 2026-12-22：事件订阅（抓媒体地址要用）
  }

  // 订阅 CDP 事件（没有 id 的那些消息）。返回取消订阅的函数。
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(fn)
    return () => { try { this.listeners.get(method)?.delete(fn) } catch {} }
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', () => reject(new Error('连不上页面调试通道')), { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      let msg
      try {
        msg = JSON.parse(String(ev.data))
      } catch {
        return
      }
      const slot = this.pending.get(msg.id)
      if (!slot) {
        // 没有 id = 事件通知，分发给订阅者
        if (msg.method) {
          const subs = this.listeners.get(msg.method)
          if (subs) for (const fn of subs) { try { fn(msg.params) } catch {} }
        }
        return
      }
      this.pending.delete(msg.id)
      if (msg.error) slot.reject(new Error(msg.error.message || 'CDP 出错'))
      else slot.resolve(msg.result || {})
    })
    await this.send('Page.enable')
    await this.send('DOM.enable')
    await this.send('Runtime.enable')
    return this
  }

  send(method, params = {}) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method} 超时`))
      }, 45000)
    })
  }

  async goto(url, waitMs = 7000) {
    await this.send('Page.navigate', { url })
    await sleep(waitMs)
  }

  async evalJS(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.text || '页面脚本执行失败')
    return r?.result?.value
  }

  // 真人式滚动：分几步滚下去，中间停顿
  async scrollBy(times = 3, stepMs = 1200) {
    for (let i = 0; i < times; i += 1) {
      await this.evalJS('window.scrollBy(0, window.innerHeight * (0.65 + Math.random() * 0.3)); true')
      await sleep(stepMs + Math.random() * 700)
    }
  }

  async screenshot() {
    const s = await this.send('Page.captureScreenshot', { format: 'png' })
    return Buffer.from(s.data, 'base64')
  }

  async close() {
    try {
      const tabs = await listTabs()
      const me = tabs.find((t) => t.webSocketDebuggerUrl === this.wsUrl)
      if (me) await fetch(`${BASE}/json/close/${me.id}`)
    } catch {
      // 关不掉就算了
    }
    try {
      this.ws?.close()
    } catch {
      // ignore
    }
  }
}

// 2026-12-24（主人要求「看完就把 Edge 关掉」）
// 只关鲸鱼娘专用 profile 的 Edge，不碰主人自己开的 Edge：
// 按命令行里的 douyin-chrome 匹配进程，绝不按进程名一刀切。
export async function closeBrowser() {
  try {
    const { execFile } = await import('node:child_process')
    const script = "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*douyin-chrome*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
    await new Promise((resolve) => {
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000 }, () => resolve())
    })
    await sleep(600)
    return true
  } catch {
    return false
  }
}
