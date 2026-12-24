// 抖音风控 / 验证码：认得出来 + 立刻用 QQ 告诉主人
// 2026-12-24 新建。
//
// 为什么要有这个文件：
//   主人在抖音那一刻触发了验证码，插件在页面上一直等、一直重试，什么也不说，
//   他完全不知道需要他自己去 Edge 里点一下。结果就是「卡着不动」。
//   这里的口径很简单：
//     1) 认得「这是风控页」（验证码 / 滑块 / 安全验证 / 操作频繁）
//     2) 认得就立刻往他 QQ 发一句，让他去处理
//     3) 让调用方马上放弃这一轮，不要重试、不要硬等
//
// 发 QQ 走 SnowLuma 的 OneBot HTTP 服务（3000 端口）。
// ⚠ token 不写死在代码里 —— 每次运行时从 SnowLuma 自己的配置文件里读，
//   免得以后发 npm 把 token 带出去。

import fs from 'node:fs'
import path from 'node:path'

const HOME = process.env.USERPROFILE || process.env.HOME || '.'
const ALERT_STATE = path.join(HOME, '.dsh', 'whale-alert.json')
const SESSION_FILE = path.join(HOME, '.dsh', 'whale-session.json')

/** 页面里认风控：返回 {blocked, words} */
export async function detectRisk(tab) {
  try {
    const r = await tab.evalJS(`(() => {
      const bodyTxt = (document.body && document.body.innerText) || '';
      const text = bodyTxt.replace(/\\s+/g, ' ').trim();
      const bodyLen = text.length;
      const url = location.href || '';

      // ① 强信号：真的弹出了验证码 / 滑块层。
      //   ⚠ 抖音页面里**常年挂着**一个空的 captcha 容器（0×0、隐藏），
      //   只按选择器存在就判会天天误报（2026-12-24 实测踩到，页面正常却报「验证码弹层」）。
      //   所以必须要求它真的可见、有尺寸。
      const vis = (el) => {
        if (!el) return false;
        const b = el.getBoundingClientRect();
        if (b.width < 40 || b.height < 40) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
        return b.bottom > 0 && b.top < window.innerHeight;
      };
      const capEls = [...document.querySelectorAll('.captcha_verify_container, #captcha_container, [class*="captcha-verify"], iframe[src*="captcha"]')];
      const capDom = capEls.some(vis);
      // ② 强信号：地址栏本身就是验证页
      const capUrl = /captcha|secsdk|\\/verify/i.test(url);
      // ③ 页面里已经画出了评论列表 → 说明这不是拦截页
      const hasComments = !!document.querySelector('[data-e2e="comment-item"], .comment-item');

      const hitWords = [];
      const pats = [
        ['验证码', /验证码/],
        ['滑块验证', /拖动滑块|滑块验证|请完成下列验证|完成验证后继续/],
        ['安全验证', /安全验证|身份验证|人机验证|环境异常/],
        ['操作频繁', /操作过于频繁|操作频繁|访问频繁|请求过于频繁|请稍后再试/],
      ];
      for (const [name, re] of pats) if (re.test(text)) hitWords.push(name);

      const words = [];
      if (capDom) words.push('验证码弹层');
      if (capUrl) words.push('验证页面');
      // 只在「页面上没有评论列表、且正文很短」时才采信文字命中。
      //   2026-12-24 实测踩过的坑：有观众留言里写了「验证码」三个字，
      //   一正则命中就把整轮评论判成被风控，评论全读不到、还误报 QQ ✗
      if (!hasComments && bodyLen <= 800 && hitWords.length) words.push(...hitWords);

      return { words: [...new Set(words)], bodyLen, hasComments, capDom: !!capDom, capUrl: !!capUrl, url };
    })()`)
    const words = (r && r.words) || []
    return { blocked: words.length > 0, words, info: r || null }
  } catch {
    return { blocked: false, words: [] }
  }
}

/** 主人的 QQ 号：从 whale-session.json 的会话 id 里抠（onebot-private-<QQ>-xxxx） */
export function ownerQQ() {
  try {
    const j = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
    const m = String(j.id || '').match(/onebot-private-(\d{5,})/)
    if (m) return m[1]
  } catch {}
  return ''
}

/** 读 SnowLuma 的 OneBot HTTP 配置（不写死 token） */
function oneBotConf() {
  const dirs = [
    path.join(HOME, 'SnowLuma', 'app', 'config'),
    path.join(HOME, 'SnowLuma', 'config'),
  ]
  for (const dir of dirs) {
    try {
      const files = fs.readdirSync(dir).filter((f) => /^onebot_.*\.json$/i.test(f))
      for (const f of files) {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
        const s = (j && j.networks && j.networks.httpServers && j.networks.httpServers[0]) || null
        if (!s || !s.port) continue
        const host = s.host || '127.0.0.1'
        const p = s.path && s.path !== '/' ? s.path.replace(/\/$/, '') : ''
        return { base: `http://${host}:${s.port}${p}`, token: s.accessToken || '' }
      }
    } catch {}
  }
  return null
}

/** 直接往主人 QQ 发一条私聊 */
export async function notifyOwner(text) {
  const qq = ownerQQ()
  const conf = oneBotConf()
  if (!qq) return { ok: false, why: '拿不到主人 QQ 号（whale-session.json 里没有 onebot-private-数字）' }
  if (!conf) return { ok: false, why: '没找到 SnowLuma 的 OneBot HTTP 配置（3000 端口那条）' }
  try {
    const res = await fetch(conf.base + '/send_private_msg', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(conf.token ? { Authorization: 'Bearer ' + conf.token } : {}),
      },
      body: JSON.stringify({
        user_id: Number(qq),
        message: [{ type: 'text', data: { text } }],
      }),
    })
    const j = await res.json().catch(() => ({}))
    const ok = res.ok && (j.retcode === 0 || j.status === 'ok')
    return { ok, why: ok ? '' : (j.message || j.wording || ('HTTP ' + res.status)) }
  } catch (e) {
    return { ok: false, why: e.message }
  }
}

/**
 * 同一个场景别刷屏：默认 30 分钟内只发一次
 * @param {string} scene 场景名，比如 'dy-captcha'
 */
export async function alertOnce(scene, text, cooldownMin = 30) {
  let st = {}
  try { st = JSON.parse(fs.readFileSync(ALERT_STATE, 'utf8')) } catch {}
  const last = Number((st && st[scene]) || 0)
  if (Date.now() - last < cooldownMin * 60_000) return { ok: false, skipped: true, why: '冷却中，刚说过' }
  const r = await notifyOwner(text)
  if (r.ok) {
    st[scene] = Date.now()
    st.lastAt = Date.now()
    st.lastScene = scene
    st.lastText = String(text).slice(0, 200)
    try {
      fs.mkdirSync(path.dirname(ALERT_STATE), { recursive: true })
      fs.writeFileSync(ALERT_STATE, JSON.stringify(st, null, 2))
    } catch {}
  }
  return r
}

/** 标准的一句提醒文案 */
export function captchaText(where) {
  return [
    `【抖音要验证码】${where || ''}`.trim(),
    '我这边被抖音的风控页挡住了，这一轮先停下，不会再硬等。',
    '你去 Edge 里把那个验证码（或滑块）做完，做完跟我说一声，我就继续。',
  ].join('\n')
}
