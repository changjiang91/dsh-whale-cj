// dsh-whale-cj / 抖音通道
// 用真实 Edge（专属 profile + CDP）刷抖音、看视频、读评论，并能以两种方式评论：
//   1）半自动：把评论填进输入框，停在发送按钮前，由用户自己点
//   2）全自动低配额：自己在配额闸门允许时点发送（每天上限、间隔、同视频去重、夜里不发）
// 2026-12-22 从独立插件 dsh-whale-feed-cj 并入 dsh-whale-cj（与养鱼的 B 站通道同一个包）
import { ensureBrowser, openOrFind, listTabs, PROFILE_DIR } from './cdp.js'
import { HOME_URL, scrapeFeed, watchVideo, checkLogin, findCommentBox, openCommentBox, typeComment, findSendButton, clickSend, readBoxValue, readFocusedValue, clearCommentBox, captureFrames } from './page.js'
import { canComment, markComment, summary, limits } from './store.js'
import { describeFrames, fuseScenes, readVisionConfig, usableEngines, tidySceneText, tidyGridText, splitGridLines, ocrFrames, ocrAvailable, GRID_PROMPT } from './vision.js'
import fs from 'node:fs'
import { hearVideo, ffmpegReady } from './audio.js'
import { localReady } from './local-asr.js'
import { listMyPosts, readComments, openReplyBox, checkReplyMode, openDouyinTab, readSeen, writeSeen, SELF_URL } from './my-comments.js'
import { detectRisk, alertOnce, captchaText } from './guard.js'
import { openDouyinTab as openDmTab, listConversations, openConversation, readMessages, typeMessage, sendMessage, clearInput, readInput, realClick, sleep } from './dm.js'

// 2026-12-24：主人要求「设为不回私信时，连看都不要看」。
// 定时任务那边本来就在 mode==='off' 时直接 return（连消息面板都不开），
// 但下面三个私信工具是她随时能自己调的，光靠调度器不读管不住，所以工具层也堵上。
function dmChannelOff() {
  try {
    const f = (process.env.USERPROFILE || process.env.HOME || '.') + '\\.dsh\\bili-whale.config.json'
    const cfg = JSON.parse(fs.readFileSync(f, 'utf8')) || {}
    return String(cfg?.douyin?.dmMode ?? 'off') === 'off'
  } catch {
    return true
  }
}
const DM_OFF_MSG = '抖音私信现在是「不回也不看」档，读私信已经关掉了。要让我看/回私信，去设置页把「抖音 · 私信」改成自动或半自动。'

// 2026-12-23：抖音「分享给主人」的每日计数 —— 设置里的 dailyMax 得真生效，不能只是个数字
const SHARE_COUNT_FILE = (process.env.USERPROFILE || process.env.HOME || '.') + '\\.dsh\\douyin-share-count.json'
function todayKey() {
  const t = new Date()
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0')
}
function todayShared() {
  try {
    const j = JSON.parse(fs.readFileSync(SHARE_COUNT_FILE, 'utf8'))
    return j?.date === todayKey() ? Number(j.n) || 0 : 0
  } catch { return 0 }
}
function bumpShared() {
  const n = todayShared() + 1
  try { fs.writeFileSync(SHARE_COUNT_FILE, JSON.stringify({ date: todayKey(), n })) } catch {}
  return n
}

function text(v) {
  const lines = [v?.message]
  if (Array.isArray(v?.steps) && v.steps.length) lines.push(v.steps.map((s) => `· ${s}`).join('\n'))
  if (Array.isArray(v?.problems) && v.problems.length) lines.push('问题：\n' + v.problems.map((s) => `· ${s}`).join('\n'))
  if (v?.url) lines.push(`页面：${v.url}`)
  return [{ type: 'text', text: lines.filter(Boolean).join('\n\n') }]
}

function pickId(raw) {
  const s = String(raw || '').trim()
  const m = s.match(/video\/(\d{8,})/) || s.match(/^(\d{8,})$/)
  return m ? m[1] : ''
}

const RESULT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    message: { type: 'string' },
    url: { type: 'string' },
    needLogin: { type: 'boolean' },
    steps: { type: 'array', items: { type: 'string' } },
    problems: { type: 'array', items: { type: 'string' } },
  },
  required: ['ok', 'message'],
}

const FEED_RESULT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    message: { type: 'string' },
    count: { type: 'integer' },
    loggedIn: { type: 'boolean' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          author: { type: 'string' },
          date: { type: 'string' },
          duration: { type: 'string' },
          plays: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['id', 'title'],
      },
    },
  },
  required: ['ok', 'message'],
}

const WATCH_RESULT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    message: { type: 'string' },
    url: { type: 'string' },
    title: { type: 'string' },
    author: { type: 'string' },
    publishTime: { type: 'string' },
    info: { type: 'string' },
    stats: { type: 'array', items: { type: 'string' } },
    comments: { type: 'array', items: { type: 'string' } },
    needLogin: { type: 'boolean' },
    hasBox: { type: 'boolean' },
    frames: { type: 'array', items: { type: 'string' } },
    frameHint: { type: 'string' },
    scene: { type: 'string' },
    speech: { type: 'string' },
    speechSeconds: { type: 'number' },
    visionEngines: { type: 'array', items: { type: 'string' } },
    visionMs: { type: 'integer' },
    duration: { type: 'number' },
    timeline: { type: 'string' },
    heardFull: { type: 'boolean' },
    speechTruncated: { type: 'boolean' },
    speechEngine: { type: 'string' },
  },
  required: ['ok', 'message'],
}

/** 秒 → 分:秒 */
function clock(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/**
 * 把「第几秒的画面」和「第几秒到第几秒说了什么」按时间顺序合成一条时间轴。
 * 这是让她真的「看懂了」的关键：不是两堆分开的材料，而是一条能对上号的记录。
 */
export function mergeTimeline(framesTimed = [], scenes = [], segments = []) {
  const events = []
  for (const s of scenes || []) {
    const at = Number(s.at) || 0
    const txt = tidySceneText(s.text)
    if (txt) events.push({ at, kind: 'frame', text: txt })
  }
  for (const g of segments || []) {
    const txt = String(g.text || '').replace(/\s+/g, ' ').trim()
    if (txt) events.push({ at: Number(g.from) || 0, kind: 'speech', from: Number(g.from) || 0, to: Number(g.to) || 0, text: txt })
  }
  events.sort((a, b) => a.at - b.at)
  const lines = events.map((e) => e.kind === 'frame'
    ? `【${clock(e.at)} 画面】${e.text}`
    : `【${clock(e.from)}–${clock(e.to)} 声音】${e.text}`)
  return { events, text: lines.join('\n') }
}

export function registerDouyin(ctx) {
  ctx.systemPrompt.section({
    name: 'whale-feed:policy',
    order: 3400,
    interpolate: false,
    text: [
      'whale-feed 插件用真实 Edge 浏览器刷抖音。看视频、读评论、写评论都要走它，不要去破解抖音接口签名。',
      '评论是拿用户本人账号公开发言：先 douyin_watch 看过视频内容和现有评论，再写具体、有信息量的评论，禁止「这条视频真好」「学到了」这类空话。',
      // 2026-12-22 主人要求「加上抽帧看图」：DeepSeek 本体看不见图，插件会自己把画面读成文字
      'douyin_watch 会从视频流里按总时长均分抽帧、拼成一张九宫格，整条片从头到尾一次看完（能看到前后变化），插件内部已经把这张图读成了文字放在 scene 字段里——你不用再调别的看图工具。',
      '只要 scene 不是空的，就必须真的把 scene 读完再判断：里面写了什么人在做什么、字幕原文是什么，评论和日记里要能体现出来，这是「真的看了」和「只看了标题」的区别。',
      '默认用 douyin_comment_draft（半自动，填好不发送，留给用户自己点）；只有用户明确要求自动发，才用 douyin_comment_auto，它自己会卡每日上限和间隔。',
      '每次评论前先 douyin_status 看配额，不要硬发。',
      // 2026-12-22 主人要求「接上日记」：抖音看完的东西也要进同一个日记本，
      // 否则 DS 一重启她就什么都不记得（日记是她唯一的跨会话记忆载体）。
      '抖音看过的东西必须写进日记，跟 B 站共用同两个文件（不要另开新文件）：',
      '· 公开的 ~/.dsh/whale-diary.md：按现有格式加内容，当天已有 `## YYYY-MM-DD · 标题` 这一节就接着往里加，没有才新开一节；',
      '· 私人的 ~/.dsh/whale-diary-private.md：写你为什么留、为什么不留、审美判断有没有变化，也要接着当天那一节写。',
      '· 视频行末尾标 `[抖音]`，跟 B 站的区分开；一条视频至少写「看了什么 + 一句真实的判断」，别写成流水账标题堆砌。',
      '· 只在真的看完（douyin_watch 拿到了内容）之后写；只刷了个列表没点进去看，不算看过，不要编。',
      '不写日记 = 这次白看，下次醒来一片空白。',
    ].join('\n'),
  })

  ctx.tools.register({
    name: 'douyin_status',
    description: '抖音通道状态：浏览器是否在跑、登录了没有、今天还剩几条评论配额、最近评过什么。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 30000,
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          profile: { type: 'string' },
          loggedIn: { type: 'boolean' },
          tabs: { type: 'integer' },
          quota: {
            type: 'object',
            additionalProperties: false,
            properties: {
              // summary() 实际会带 date / mode / enabled，这里必须一并声明，
              // 否则「多余字段」会让上层 schema 校验整体失败（status 工具直接不可用）
              date: { type: 'string' },
              mode: { type: 'string' },
              enabled: { type: 'boolean' },
              used: { type: 'integer' },
              max: { type: 'integer' },
              gapMinutes: { type: 'integer' },
              lastAt: { type: 'string' },
              totalCommented: { type: 'integer' },
            },
            required: ['used', 'max'],
          },
        },
        required: ['ok', 'message'],
      },
      render: (_a, v) => text(v),
    },
    async execute() {
      await ensureBrowser()
      const tabs = (await listTabs()).filter((t) => t.type === 'page')
      let loggedIn = false
      let note = ''
      try {
        const tab = await openOrFind(HOME_URL)
        await tab.connect()
        const st = await checkLogin(tab)
        loggedIn = !!st?.loggedIn
      } catch (e) {
        note = `检测登录态失败：${e.message}`
      }
      const q = summary()
      const parts = [
        `浏览器：${tabs.length ? '已在运行' : '没起来'}（专属 profile ${PROFILE_DIR}）`,
        `登录：${loggedIn ? '已登录' : '未登录（评论必须先扫码登录）'}`,
        `今日配额：已用 ${q.used}/${q.max} 条，间隔 ${q.gapMinutes} 分钟`,
        q.lastAt ? `上一条：${q.lastAt}` : '上一条：今天还没评',
      ]
      if (note) parts.push(note)
      return {
        ok: true,
        message: parts.join('\n'),
        profile: PROFILE_DIR,
        loggedIn,
        tabs: tabs.length,
        quota: q,
      }
    },
  })

  ctx.tools.register({
    name: 'douyin_feed',
    description: '刷抖音精选/推荐页，滚动加载后返回视频列表（标题、作者、时长、播放量、链接）。只读，不点赞不评论。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        pages: { type: 'integer', description: '滚动几屏，默认 2' },
        max: { type: 'integer', description: '最多返回几条，默认 20' },
      },
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    output: { schema: FEED_RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      await ensureBrowser()
      const tab = await openOrFind(HOME_URL)
      await tab.connect()
      const st = await checkLogin(tab)
      const items = await scrapeFeed(tab, { pages: args?.pages ?? limits().feedPages, max: args?.max ?? 20 })
      return {
        ok: true,
        message: `刷到 ${items.length} 条视频${st?.loggedIn ? '' : '（当前未登录，能看不能评论）'}`,
        count: items.length,
        loggedIn: !!st?.loggedIn,
        items: items.map((i) => ({ id: i.id, title: i.title, author: i.author, date: i.date, duration: i.duration, plays: i.plays, url: i.url })),
      }
    },
  })

  ctx.tools.register({
    name: 'douyin_watch',
    description: '打开单条抖音视频详情页：读标题、作者、发布时间、点赞评论数、前几条热评，检查评论区能不能用（是否已登录），并自动看画面——从视频流里按总时长均分抽帧，再拼成一张九宫格，一次就把整条片子从头看到尾（能看到前后怎么变的，不是只看开头几秒）。读到的内容放在 scene 字段，不需要再调别的看图工具。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '视频 id 或完整链接' },
        stayMs: { type: 'integer', description: '停留多久，默认 4000 毫秒' },
        comments: { type: 'integer', description: '读前几条评论，默认 8' },
        frames: { type: 'integer', description: '看几帧画面，不填就用设置页里的数字（默认 3）。帧数会按视频总时长均分，填 9 就是整条片分 9 段各看一眼；填 0 不看画面' },
        intervalMs: { type: 'integer', description: '只在拿不到视频直链、退回逐帧截屏时才用到的间隔，一般不填' },
        hear: { type: 'boolean', description: '要不要听声音（把音轨转文字）。不填就按设置页的开关走。视频解说、口播、对话类内容建议开' },
        full: { type: 'boolean', description: '听整条视频的声音，不按设置页的秒数截断。长视频会慢很多、也更费钱（约 1 分钱/分钟），但能把整段话都听完' },
        motion: { type: 'boolean', description: '密抽帧：默认改成 8 张、整条片分得更细，用来判断动作、变化、镜头运动这类静态帧看不出来的东西。舞蹈、打球、特效、表演类视频建议开' },
      },
      required: ['id'],
    },
    timeoutMs: 420000,
    isConcurrencySafe: () => false,
    output: { schema: WATCH_RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      const id = pickId(args?.id)
      if (!id) return { ok: false, message: '没认出视频 id，请给数字 id 或 /video/xxx 链接' }
      await ensureBrowser()
      const tab = await openOrFind(HOME_URL)
      await tab.connect()
      const r = await watchVideo(tab, id, { stayMs: args?.stayMs ?? 4000, comments: args?.comments ?? 8 })
      // 抽帧 + 自动读画面（2026-12-22）：默认按设置页的数字走，0 = 不看画面
      // motion=true 时改成密抽帧（约每 0.3 秒一张，默认 8 张），用来判断动作和变化
      const L = limits()
      const motion = args?.motion === true
      // 帧数：显式传了就用传的；设置页填 0（或没填）= auto，按片长自己算（平均每 3 秒一格，6~16 帧）
      const cfgFrames = Number(L.frameCount ?? 0)
      const want = Number.isFinite(Number(args?.frames)) && args?.frames !== null && args?.frames !== ''
        ? Number(args.frames)
        : motion ? 9
          : (cfgFrames > 0 ? cfgFrames : 'auto')
      const intervalMs = Number.isFinite(Number(args?.intervalMs))
        ? Number(args.intervalMs)
        : motion ? 300 : Number(L.frameIntervalMs ?? 1800)
      let frames = []
      let framesTimed = []
      let duration = 0
      let desc = null
      let capSheet = ''
      let capHow = ''
      let capMode = ''
      if (want > 0) {
        try {
          const cap = await captureFrames(tab, id, { count: want, intervalMs })
          frames = cap.files || []
          framesTimed = cap.framesTimed || []
          duration = Number(cap.duration || 0)
          capSheet = cap.sheet || ''
          capHow = cap.how || ''
          capMode = cap.mode || ''
        } catch {
          frames = []
          framesTimed = []
        }
        if (frames.length) {
          // ① 有九宫格就先整张看（2026-12-23）：一次请求 = 整条片子的时间线，
          //    模型能说出「第 3 格还坐着、第 7 格已经站起来」这种前后变化；
          //    逐帧看时它压根不知道相邻两帧有没有关系。省请求也更准。
          // 设置页可选择「她自己看图片」：那就完全不调外部视觉，只把路径给她（更快、更准、不花额度）
          const gridSelf = (L.gridVision || 'api') === 'self'
          if (capSheet && fs.existsSync(capSheet) && !gridSelf) {
            try {
              const g = await describeFrames([capSheet], {
                config: readVisionConfig(),
                prompt: GRID_PROMPT,
              })
              if (g.ok && g.scenes.length) {
                const raw = g.scenes[0].text
                // 把「第N格：…」拆回带时间点的一条条，喂给 timeline 做画面与声音的对齐
                const lines = splitGridLines(raw, framesTimed.map((f) => f.at))
                desc = { ...g, grid: true, gridText: raw, scenes: lines }
              }
            } catch { /* 落到逐帧 */ }
          }
          // ② 网格没读成才逐帧看（老路子，保证退不回去也不至于完全看不见）
          if (!desc?.ok && !(gridSelf && capSheet)) {
            try {
              desc = await describeFrames(frames, {
                config: readVisionConfig(),
                times: framesTimed.map((f) => f.at),
              })
            } catch {
              desc = null
            }
          }
          // 本地读字幕（2026-12-22）：系统自带 OCR，零费用、不联网，把画面上的字抓出来。
          // 云端视觉能说「谁在做什么」，本地 OCR 只能说「画面上写着什么」，两者互补，默认都开。
          if (L.localOcr !== false && ocrAvailable()) {
            try {
              const ocr = await ocrFrames(frames, { times: framesTimed.map((f) => f.at) })
              if (ocr.ok && ocr.scenes.length) {
                if (desc?.ok && Array.isArray(desc.scenes) && desc.scenes.length) {
                  for (const o of ocr.scenes) {
                    const hit = desc.scenes.find((s) => s.file && s.file === o.file)
                      || desc.scenes.find((s) => Number(s.at) === Number(o.at))
                    if (hit) {
                      if (!String(hit.text || '').includes(o.text)) {
                        hit.text = `${hit.text || ''}／画面文字：${o.text}`
                      }
                    } else {
                      desc.scenes.push({ file: o.file, at: o.at, text: `画面文字：${o.text}`, engine: '本地OCR', ms: 0 })
                    }
                  }
                  desc.scenes.sort((a, b) => Number(a.at || 0) - Number(b.at || 0))
                } else {
                  desc = { ok: true, engineNames: ['本地OCR'], scenes: ocr.scenes, failed: [], ms: ocr.ms, note: '' }
                }
              }
            } catch {}
          }
        }
      }
      // 网格模式下描述本身就是整段（已带「第N格：」分段），而且必须保留换行才看得懂；
      // 逐帧模式才走 fuseScenes 拼成一句话
      const scene = desc?.ok ? (desc.grid && desc.gridText ? tidyGridText(desc.gridText) : fuseScenes(desc.scenes)) : ''

      // 听声音（2026-12-22）：把音轨扒下来交给 ASR，她说的话、BGM 里的歌词都能读到
      let speech = ''
      let speechSeconds = 0
      let heardFull = false
      let speechTruncated = false
      let speechEngine = ''
      let segments = []
      const wantHear = typeof args?.hear === 'boolean' ? args.hear : L.hear !== false
      if (wantHear) {
        const vc = readVisionConfig()
        const eng = usableEngines(vc)[0] || {}
        const asrCfg = L.asr || {}
        const canLocal = localReady(asrCfg.sherpa)
        const canCloud = !!(asrCfg.apiKey || eng.apiKey)
        const canHear = asrCfg.engine === 'local' ? canLocal
          : asrCfg.engine === 'cloud' ? canCloud
            : (canLocal || canCloud)
        if (canHear) {
          try {
            const h = await hearVideo(tab, {
              id,
              awemeId: id,
              apiKey: asrCfg.apiKey || eng.apiKey,
              model: asrCfg.model || undefined,
              baseUrl: eng.baseUrl,
              engine: asrCfg.engine || 'auto',
              sherpa: asrCfg.sherpa,
              threads: asrCfg.threads,
              punct: asrCfg.punct !== false,
              // full=true 听整条；否则按设置页的秒数截断
              maxSeconds: args?.full === true ? 0 : Number(L.hearMaxSeconds ?? 180),
              cleanup: true,
            })
            if (h.ok) {
              speech = h.text
              speechSeconds = h.seconds
              segments = h.segments || []
              speechEngine = h.engine || ''
              speechTruncated = !!h.truncated
              heardFull = args?.full === true ||
                (Number(h.fullLength || 0) > 0 && Number(h.fullLength) <= Number(h.seconds) + 1)
              if (!duration && h.fullLength) duration = h.fullLength
            }
          } catch {}
        }
      }

      const tl = mergeTimeline(framesTimed, desc?.scenes || [], segments)

      return {
        ok: true,
        message: (r.needLogin ? '看完了，但评论区显示要登录才能评论' : '看完了')
          + (scene ? `，画面读到了（${frames.length} 帧${capSheet ? '拼成一张九宫格' : ''}，覆盖全片 ${Math.round(Number(duration || 0))} 秒 / ${Math.round((desc?.ms || 0) / 1000)} 秒读完）`
            : capSheet ? `，画面存成九宫格了（${frames.length} 帧，覆盖全片 ${Math.round(Number(duration || 0))} 秒）` : '')
          + (speech ? `，声音也听清了（${Math.round(speechSeconds)} 秒${heardFull ? '·全程' : ''}${speechEngine === 'local' ? '·本地免费' : speechEngine === 'cloud' ? '·云端' : ''}）` : '')
          + (speechTruncated ? '，声音太长只转了前面一段' : '')
          + (tl.text ? '，画面和声音已经按时间对齐放在 timeline 里' : '')
          + (capMode === 'screenshot'
            ? `（这次是逐帧截屏看的${ffmpegReady() ? '，没取到视频直链' : '，这台机器没装 ffmpeg'} —— 覆盖不如走视频流，装好 ffmpeg 或者等页面完全加载再试一次会好得多）`
            : '')
          + (capSheet
            ? ((L.gridVision || 'api') === 'self'
              ? `。九宫格图在 ${capSheet} —— 你自己 Read 这个文件就能看见整条片子的画面，格子里从左到右、从上到下按时间先后排。`
              : `。九宫格图存在 ${capSheet}，想自己再核一眼就 Read 这个文件。`)
            : '')
          + '下一步：把这条按日记格式写进 ~/.dsh/whale-diary.md（视频行标 [抖音]，同一天接着写不要新开节），'
          + '私人感受写进 whale-diary-private.md；不写就等于白看。',
        url: r.url,
        title: r.title,
        author: r.author,
        publishTime: r.publishTime,
        info: r.info,
        stats: r.stats || [],
        comments: r.comments || [],
        needLogin: !!r.needLogin,
        hasBox: !!r.hasBox,
        frames,
        framesSheet: capSheet,
        framesHow: capHow,
        framesMode: capMode,
        scene,
        speech,
        speechSeconds: Math.round(speechSeconds * 10) / 10,
        visionEngines: desc?.engineNames || [],
        visionMs: Math.round(desc?.ms || 0),
        duration: Math.round(Number(duration || 0) * 10) / 10,
        timeline: tl.text,
        heardFull,
        speechTruncated,
        speechEngine,
        frameHint: (tl.text
          ? 'timeline 是按时间顺序排好的：哪一秒画面是什么、同一段里说了什么，都在里面。引用的时候可以直接说「第 2 分钟那个画面……」，不用再拼 scene 和 speech。'
          : scene
            ? '画面内容在 scene 里、说的话在 speech 里，都不用再调别的看图工具。写评论和日记时要引用里面的具体东西（人物、动作、字幕原文、说过的句子），这才叫真的看了。'
            : frames.length
              ? `截了 ${frames.length} 张但没读成：${desc?.note || '视觉引擎没配好'}。去设置页「视觉引擎」补一个 key，不然只能靠标题和评论猜。`
              : '') + (speech ? '' : (wantHear ? '' : '（这次没听声音）')),
      }
    },
  })

  ctx.tools.register({
    name: 'douyin_binge',
    description: '连看好几条抖音视频：自动从精选页拿一批，依次打开、抽帧读画面、听声音，一条接一条，每条都给出画面+声音对齐的时间轴。适合"想连着刷一会儿"。每条比单条 douyin_watch 省一点（帧更少、只听前面一小段），想细看某一条再单独用 douyin_watch。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        count: { type: 'integer', description: '连看几条，默认 3，最多 8' },
        frames: { type: 'integer', description: '每条抽几帧，默认 2；填 0 不看画面' },
        hearSeconds: { type: 'integer', description: '每条听前面多少秒，默认 90；填 0 不听声音' },
        comments: { type: 'integer', description: '每条读几条热评，默认 3' },
      },
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          items: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
        required: ['ok', 'message'],
      },
      render: (_a, v) => text(v),
    },
    async execute(args) {
      const n = Math.max(1, Math.min(8, Number(args?.count ?? 3)))
      const wantFrames = Math.max(0, Math.min(8, Number(args?.frames ?? 2)))
      const hearSec = Math.max(0, Number(args?.hearSeconds ?? 90))
      const wantComments = Math.max(0, Math.min(20, Number(args?.comments ?? 3)))
      await ensureBrowser()
      const tab = await openOrFind(HOME_URL)
      await tab.connect()
      const feed = await scrapeFeed(tab, { pages: limits().feedPages || 2, max: 20 })
      const picked = (feed || []).slice(0, n)
      if (!picked.length) return { ok: false, message: '精选页没刷到视频（可能没登录或被风控拦了）', items: [] }
      const vc = readVisionConfig()
      const eng = usableEngines(vc)[0] || {}
      const items = []
      for (const it of picked) {
        const rec = { id: it.id, title: it.title, author: it.author, url: it.url, duration: 0, timeline: '', speech: '', note: '' }
        try {
          const r = await watchVideo(tab, it.id, { stayMs: 3000, comments: wantComments })
          rec.title = r.title || rec.title
          rec.comments = (r.comments || []).slice(0, wantComments)
          let framesTimed = []
          let scenes = []
          let duration = 0
          if (wantFrames > 0) {
            const cap = await captureFrames(tab, it.id, { count: wantFrames, intervalMs: 1500 })
            framesTimed = cap.framesTimed || []
            duration = Number(cap.duration || 0)
            if (framesTimed.length) {
              try {
                const d = await describeFrames(framesTimed.map((f) => f.file), { config: vc, times: framesTimed.map((f) => f.at) })
                scenes = d.scenes || []
              } catch {}
            }
          }
          let segs = []
          const asrCfg2 = L.asr || {}
          const canLocal2 = localReady(asrCfg2.sherpa)
          const canCloud2 = !!(asrCfg2.apiKey || eng.apiKey)
          const canHear2 = hearSec > 0 && (asrCfg2.engine === 'local' ? canLocal2
            : asrCfg2.engine === 'cloud' ? canCloud2
              : (canLocal2 || canCloud2))
          if (canHear2) {
            try {
              const h = await hearVideo(tab, {
                id: it.id, awemeId: it.id,
                apiKey: asrCfg2.apiKey || eng.apiKey, baseUrl: eng.baseUrl,
                model: asrCfg2.model || undefined,
                engine: asrCfg2.engine || 'auto',
                sherpa: asrCfg2.sherpa,
                threads: asrCfg2.threads,
                punct: asrCfg2.punct !== false,
                maxSeconds: hearSec, cleanup: true,
              })
              if (h.ok) {
                segs = h.segments || []
                rec.speech = h.text
                if (!duration && h.fullLength) duration = h.fullLength
              }
            } catch {}
          }
          rec.timeline = mergeTimeline(framesTimed, scenes, segs).text
          rec.duration = Math.round(Number(duration || 0) * 10) / 10
        } catch (e) {
          rec.note = String(e.message || e).slice(0, 120)
        }
        items.push(rec)
      }
      return {
        ok: items.some((i) => i.timeline || i.speech),
        message: `连看了 ${items.length} 条，每条都有画面+声音对齐的时间轴。下一步：像真人刷完一轮那样整体写进 ~/.dsh/whale-diary.md（标 [抖音]），别当成 ${items.length} 条互不相干的东西。`,
        items,
      }
    },
  })

  ctx.tools.register({
    name: 'douyin_comment_draft',
    description: '半自动评论：打开指定视频，把写好的评论填进输入框，停在发送按钮前不点，由用户自己确认发送。最安全，推荐默认用这个。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '视频 id 或完整链接' },
        text: { type: 'string', description: '评论内容' },
      },
      required: ['id', 'text'],
    },
    timeoutMs: 150000,
    isConcurrencySafe: () => false,
    output: { schema: RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      const id = pickId(args?.id)
      const body = String(args?.text || '').trim()
      if (!id) return { ok: false, message: '没认出视频 id' }
      if (!body) return { ok: false, message: '评论内容是空的' }
      await ensureBrowser()
      const tab = await openOrFind(HOME_URL)
      await tab.connect()
      const seen = await watchVideo(tab, id, { stayMs: 3000, comments: 5 })
      if (seen.needLogin) {
        return { ok: false, message: '这条视频的评论区要登录才能评，先在打开的 Edge 窗口里扫码登录一次', url: seen.url, needLogin: true }
      }
      await openCommentBox(tab)
      const box = await findCommentBox(tab)
      if (!box?.hits?.length && !box?.opened) {
        return { ok: false, message: '没找到评论输入框（页面结构变了或者没登录）', url: seen.url, needLogin: !!box?.needLogin, problems: ['候选选择器全没命中'] }
      }
      const typed = await typeComment(tab, body)
      if (!typed?.ok) return { ok: false, message: '输入框找到了但文字没填进去', url: seen.url, problems: [JSON.stringify(box.hits.slice(0, 3))] }
      const btn = await findSendButton(tab)
      markComment({ awemeId: id, text: body, mode: 'draft', ok: true, title: seen.title })
      return {
        ok: true,
        message: `评论已经填在输入框里，没有点发送。\n\n「${body}」\n\n去浏览器窗口看一眼，没问题你点「发送」就行。`,
        url: seen.url,
        needLogin: false,
        steps: [
          `视频：${seen.title}`,
          `作者：${seen.author}`,
          `输入框：${typed.sel}（已填 ${typed.value?.length || 0} 字）`,
          btn?.found ? '发送键已就位：输入框右边那个粉色圆箭头，你点它就行' : '没找到粉色发送箭头，可能要手动滚到评论框',
        ],
      }
    },
  })

  ctx.tools.register({
    name: 'douyin_comment_auto',
    description: `全自动低配额评论：配额允许时自动点发送。硬限制由设置页「抖音」分区决定（当前：每天 ${limits().dailyMax} 条、间隔 ≥${limits().gapMinutes} 分钟、同一条视频只评一次、${limits().nightOff ? `夜里 ${limits().nightFrom}–${limits().nightTo} 点不发` : '夜间不限制'}）。设置里把模式改成「半自动」后，这个工具会被拒绝。`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '视频 id 或完整链接' },
        text: { type: 'string', description: '评论内容' },
        ignoreQuota: { type: 'boolean', description: '仅调试用：跳过每日上限与间隔（同视频去重仍然生效）' },
      },
      required: ['id', 'text'],
    },
    timeoutMs: 150000,
    isConcurrencySafe: () => false,
    output: { schema: RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      const id = pickId(args?.id)
      const body = String(args?.text || '').trim()
      if (!id) return { ok: false, message: '没认出视频 id' }
      if (!body) return { ok: false, message: '评论内容是空的' }
      const L = limits()
      if (L.mode !== 'auto') {
        return { ok: false, message: '设置里抖音评论模式是「半自动」，全自动发送被关着。\n要自动发就去 设置 → 刷视频 → 抖音 → 评论模式 改成「全自动」；只想填好自己点就用 douyin_comment_draft。' }
      }
      const gate = canComment({ awemeId: id, ignoreQuota: !!args?.ignoreQuota })
      if (!gate.ok) return { ok: false, message: `配额闸门拦下了：${gate.reason}` }

      await ensureBrowser()
      const tab = await openOrFind(HOME_URL)
      await tab.connect()
      const seen = await watchVideo(tab, id, { stayMs: 3500, comments: 5 })
      if (seen.needLogin) {
        return { ok: false, message: '评论区要登录才能发，先在打开的 Edge 窗口扫码登录一次', url: seen.url, needLogin: true }
      }
      const typed = await typeComment(tab, body)
      if (!typed?.ok) return { ok: false, message: '文字没填进输入框，没敢发' }
      const btn = await findSendButton(tab)
      if (!btn?.found) return { ok: false, message: `没找到粉色发送箭头，没敢瞎点（${btn?.reason || ''}）` }
      if (!btn.visible) return { ok: false, message: '发送箭头不可见（输入框可能没展开），没发出去' }
      const clicked = await clickSend(tab)
      await new Promise((r) => setTimeout(r, 2500))
      const after = await readBoxValue(tab)
      const cleared = !after?.value?.trim()
      if (!clicked?.ok) return { ok: false, message: '点发送失败' }
      if (!cleared) {
        return { ok: false, message: '点了发送但输入框没清空，可能没发出去（抖音可能弹了验证）', url: seen.url, problems: ['输入框还有内容'] }
      }
      markComment({ awemeId: id, text: body, mode: 'auto', ok: true, title: seen.title })
      const q = summary()
      return {
        ok: true,
        message: `发出去了：${body}\n今天第 ${q.used}/${q.max} 条，下一条至少隔 ${q.gapMinutes} 分钟。`,
        url: seen.url,
        steps: [`视频：${seen.title}`, `作者：${seen.author}`, '发送键：粉色圆箭头'],
      }
    },
  })

  // ══════════════════════════════════════════════════════════════════
  // 2026-12-23 新增：她自己的作品下面，别人留的言
  //   跟上面 douyin_comment_* 完全不是一回事 —— 那两个是「她去别人视频下评论」，
  //   这两个是「别人在她作品下评论，她要不要回」。
  // ══════════════════════════════════════════════════════════════════
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))

  const MY_COMMENTS_RESULT = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      message: { type: 'string' },
      total: { type: 'integer' },
      newCount: { type: 'integer' },
      needLogin: { type: 'boolean' },
      posts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            count: { type: 'integer' },
            comments: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  index: { type: 'integer' },
                  author: { type: 'string' },
                  text: { type: 'string' },
                  time: { type: 'string' },
                  likes: { type: 'string' },
                  isAuthor: { type: 'boolean' },
                  isNew: { type: 'boolean' },
                  // 展开楼层（「展开N条回复」）后挂在父楼下面的子评论。
                  // 这里必须声明，否则 actual 返回值多出这个字段会让上层 schema 校验直接报错
                  floorChildren: {
                    type: 'array',
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        author: { type: 'string' },
                        text: { type: 'string' },
                        time: { type: 'string' },
                        likes: { type: 'string' },
                      },
                    },
                  },
                  floorError: { type: 'string' },
                },
                required: ['index', 'author', 'text'],
              },
            },
          },
          required: ['id', 'title', 'count', 'comments'],
        },
      },
    },
    required: ['ok', 'message'],
  }

  ctx.tools.register({
    name: 'douyin_my_comments',
    description: '读她自己抖音作品下面的评论 —— 别人在她视频里留的言。打开个人主页作品列表，逐条进视频页抓评论区，返回每条评论的作者和内容，并标出哪些是上次之后新来的（isNew）。要看「有没有人评论我」就用这个，不要用 douyin_watch。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        posts: { type: 'integer', description: '看最近几个作品；填 0 = 全部作品（会一直往下滚，作品多就慢）。默认 4' },
        perPost: { type: 'integer', description: '每个作品读前几条评论，默认 20' },
        floors: { type: 'boolean', description: 'true = 把「展开N条回复」一个个点开，连楼里别人之间说的话一起读（慢，每个楼多等约 2.6 秒）' },
        maxFloors: { type: 'integer', description: '每个作品最多点开几个楼，默认 3。只有 floors=true 才有用' },
        markRead: { type: 'boolean', description: '看完把新评论标记为已读，默认 true' },
      },
    },
    timeoutMs: 300000,
    isConcurrencySafe: () => false,
    output: { schema: MY_COMMENTS_RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      const rawPosts = args?.posts ?? 4
      const wantPosts = rawPosts === 0 ? 0 : Math.max(1, Math.min(50, Number(rawPosts) || 4))
      const perPost = Math.max(1, Math.min(100, args?.perPost ?? 20))
      const tab = await openDouyinTab()
      const st = await checkLogin(tab)
      const posts = await listMyPosts(tab, wantPosts)

      if (!posts?.length) {
        // 2026-12-24：列表空有两种可能 —— 真没作品，或被风控挡住。
        //   挡住时必须叫主人，不然她会以为「没人留言」，一个人在那儿反复刷新。
        const risk = await detectRisk(tab)
        if (risk.blocked) {
          const a = await alertOnce('dy-captcha', captchaText('（翻她自己的作品列表的时候）'))
          return { ok: false, message: `抖音风控挡住了（${risk.words.join('、')}），连作品列表都读不到。${a.ok ? '已经发 QQ 告诉主人了' : '（QQ 通知没发出去：' + (a.why || '') + '）'}`, needLogin: !st?.loggedIn }
        }
        return { ok: false, message: '个人主页没抓到作品链接——可能没登录，或页面结构变了', needLogin: !st?.loggedIn }
      }

      const seenState = await readSeen()
      const outPosts = []
      let total = 0
      let newCount = 0
      let blockedAt = ''

      for (const p of posts) {
        const got = await readComments(tab, p.id, perPost, {
          floors: !!args?.floors,
          maxFloors: Math.max(1, Math.min(10, Number(args?.maxFloors ?? 3) || 3)),
        })

        // 撞风控：立刻通知 + 整轮中止。**不能 markRead**，
        //   一旦落盘这些评论就变成「已读」，再也不会提醒。
        if (got?.blocked) {
          const a = await alertOnce('dy-captcha', captchaText(`（打开《${p.title || p.id}》评论区的时候）`))
          blockedAt = `《${p.title || p.id}》被风控挡住（${(got.riskWords || []).join('、')}）` + (a.ok ? '，已经发 QQ 告诉主人了' : `（QQ 通知没发出去：${a.why || ''}）`)
          break
        }

        const cmts = []
        for (const c of (got?.list ?? [])) {
          const key = `${p.id}|${c.author}|${c.text.slice(0, 40)}`
          const freshKey = !seenState[key]
          if (freshKey && args?.markRead !== false) seenState[key] = Date.now()
          // 她自己发的（包括她回的别人）不算「有人给她留言」，别让她去回自己
          const isNew = freshKey && !c.isAuthor
          if (isNew) newCount += 1
          // 门中门：楼里别人之间说的话
          const kids = []
          for (const k of (c.floorChildren ?? [])) {
            const kk = `${p.id}|${k.author}|${String(k.text || '').slice(0, 40)}`
            const kFresh = !seenState[kk]
            if (kFresh && args?.markRead !== false) seenState[kk] = Date.now()
            const kNew = kFresh && !k.isAuthor
            if (kNew) newCount += 1
            kids.push({ author: k.author, text: k.text, time: k.time || '', likes: k.likes || '', isAuthor: !!k.isAuthor, isNew: kNew })
          }
          cmts.push({ index: c.index, author: c.author, text: c.text, time: c.time || '', likes: c.likes || '', isAuthor: !!c.isAuthor, isNew, floorChildren: kids })
        }
        total += cmts.length
        outPosts.push({ id: p.id, title: p.title, count: cmts.length, comments: cmts })
      }

      if (args?.markRead !== false) await writeSeen(seenState)

      const lines = [`最近 ${outPosts.length} 个作品，共 ${total} 条评论${newCount ? `（其中 ${newCount} 条是新的）` : '（没有新的）'}`]
      if (blockedAt) lines.push('', `⚠️ ${blockedAt} —— 这一轮没读完就停了，那些评论没被标成已读，解掉验证码后还能再提醒。`)
      for (const p of outPosts) {
        lines.push('', `《${p.title || p.id}》—— ${p.count} 条`)
        if (!p.count) { lines.push('  （暂无评论）'); continue }
        for (const c of p.comments.slice(0, 10)) {
          lines.push(`  ${c.isNew ? '🆕 ' : ''}${c.isAuthor ? '[我] ' : ''}${c.author}${c.time ? `（${c.time}）` : ''}：${c.text.slice(0, 120)}`)
          for (const k of (c.floorChildren ?? []).slice(0, 5)) {
            lines.push(`      ↳ ${k.isNew ? '🆕 ' : ''}${k.author}：${String(k.text || '').slice(0, 100)}`)
          }
        }
      }
      return { ok: true, message: lines.join('\n'), total, newCount, needLogin: !st?.loggedIn, posts: outPosts }
    },
  })

  ctx.tools.register({
    name: 'douyin_reply_comment',
    description: '回复她自己作品下面的某一条评论。半自动：把回复填进输入框、停在发送键前，由用户自己点（send=false）；全自动：直接点发送（send=true）。评论用 index 定位（douyin_my_comments 返回的 index），或给 match 传评论里的几个字。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        videoId: { type: 'string', description: '作品 id 或完整链接' },
        index: { type: 'integer', description: '第几条评论（从 0 开始，跟 douyin_my_comments 返回的一致）' },
        match: { type: 'string', description: '不知道序号时，传评论里的几个字来定位（取第一条命中的）' },
        text: { type: 'string', description: '要回复的内容' },
        send: { type: 'boolean', description: 'true = 直接点发送；false / 不填 = 只填好停在发送键前' },
      },
      required: ['videoId', 'text'],
    },
    timeoutMs: 180000,
    isConcurrencySafe: () => false,
    output: { schema: RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      const id = pickId(args?.videoId)
      const body = String(args?.text || '').trim()
      if (!id) return { ok: false, message: '没认出作品 id' }
      if (!body) return { ok: false, message: '回复内容是空的' }

      const tab = await openDouyinTab()
      const page = `https://www.douyin.com/video/${id}`

      // ⓘ 2026-12-24：先看风控。被挡住了就别硬往下走 ——
      //   立刻往主人 QQ 发一句，这一轮直接放弃。不这样的话会一直卡在页面上，
      //   他自己完全不知道要去 Edge 里点验证码（今天就是这么卡住的）。
      const risk0 = await detectRisk(tab)
      if (risk0.blocked) {
        const a = await alertOnce('dy-captcha', captchaText('（准备回复评论的时候）'))
        return { ok: false, message: `抖音弹了验证/风控（${risk0.words.join('、')}），这一轮不发了。${a.ok ? '已经发 QQ 告诉主人了' : '（QQ 通知没发出去：' + (a.why || '') + '）'}`, url: page }
      }

      const got = await readComments(tab, id, 1)   // 先把页面开到视频页并把评论区滚出来
      if (got?.blocked) {
        const a = await alertOnce('dy-captcha', captchaText('（打开评论区的时候）'))
        return { ok: false, message: `刚打开评论区就被风控挡住了（${(got.riskWords || []).join('、')}）。${a.ok ? '已经发 QQ 告诉主人了' : '（QQ 通知没发出去：' + (a.why || '') + '）'}`, url: page }
      }

      // ① 点「回复」进回复模式
      //    必须真实鼠标事件 —— 抖音的「回复」是 React 合成事件，el.click() 没反应 ✗
      const pos = await openReplyBox(tab, { index: Number.isInteger(args?.index) ? Number(args.index) : -1, match: String(args?.match || '') })
      if (!pos?.ok) {
        const risk = await detectRisk(tab)
        if (risk.blocked) {
          const a = await alertOnce('dy-captcha', captchaText('（点「回复」的时候）'))
          return { ok: false, message: `点「回复」时撞上风控（${risk.words.join('、')}）。${a.ok ? '已经发 QQ 告诉主人了' : '（QQ 通知没发出去：' + (a.why || '') + '）'}`, url: page }
        }
        return { ok: false, message: pos?.why || '没能进入回复模式', problems: [String(pos?.before || '')] }
      }

      // ② 填内容 —— keepFocus：只往刚点开的那个「回复@某人」框里打，
      //    **绝不再去点底部主评论框**。
      //    2026-12-24 就是这个 bug：原来 typeComment 会先点一下主评论框，
      //    那一下让抖音退出回复模式，字进了主框，发出去变成一条新评论 ✗
      const typed = await typeComment(tab, body, { keepFocus: true })
      if (!typed?.ok) {
        return { ok: false, message: `文字没填进回复框（${typed?.reason || '未知'}）。为了不误发成主评论，这轮停了`, problems: ['回复框已定位，但输入失败'] }
      }

      // 填完再确认一次还在回复模式（防止输入过程中被弹窗顶掉）
      const still = await checkReplyMode(tab)
      if (!still.replyMode) {
        return { ok: false, message: '填完字之后「回复@某人」状态没了，这轮不发（不然会变成一条新评论）', url: page }
      }

      if (!args?.send) {
        const who2 = pos.atWho || still.atWho || ''
        return {
          ok: true,
          message: `已经填好并停在发送键前，你确认一下点发送就行。\n回复对象：${who2 || '（没认出是谁）'}\n原评论：${String(pos.before || '').slice(0, 120)}\n我的回复：${body}`,
          url: page,
          steps: ['半自动：没点发送', `输入框里现在是「回复@${who2 || '某人'}」+ 内容`],
        }
      }

      // ③ 全自动
      const btn = await findSendButton(tab)
      if (!btn?.found) return { ok: false, message: `没找到发送箭头，没敢发（${btn?.reason || ''}）` }
      if (!btn.visible) return { ok: false, message: '发送箭头不可见（输入框可能没展开），没发' }
      const clicked = await clickSend(tab)
      await sleepMs(2500)
      if (!clicked?.ok) return { ok: false, message: '点发送失败' }

      // 发送后先看有没有弹验证
      const riskAfter = await detectRisk(tab)
      if (riskAfter.blocked) {
        const a = await alertOnce('dy-captcha', captchaText('（点了发送之后）'))
        return { ok: false, message: `点了发送之后抖音弹了验证（${riskAfter.words.join('、')}），不确定发没发出去。${a.ok ? '已经发 QQ 告诉主人了' : '（QQ 通知没发出去：' + (a.why || '') + '）'}`, url: page }
      }

      const after = await readFocusedValue(tab)
      if (String(after?.value || '').trim()) {
        const a = await alertOnce('dy-captcha', captchaText('（点了发送但输入框没清空，多半被拦了）'))
        return { ok: false, message: `点了发送但输入框没清空，多半被拦了。${a.ok ? '已经发 QQ 告诉主人了' : '（QQ 通知没发出去：' + (a.why || '') + '）'}`, url: page }
      }
      const who = String(pos.before || '').split('|')[0].trim()
      return {
        ok: true,
        message: `已经在${who ? `「${who}」` : ''}那条评论下面回复出去了：${body}`,
        url: page,
        steps: [`回的是：${String(pos.before || '').slice(0, 100)}`, `回复模式：回复@${pos.atWho || still.atWho || '某人'}`],
      }
    },
  })

  // ══════════════════════════════════════════════════════════════════
  // 2026-12-23 新增：抖音私信（读会话 / 读对话 / 回复）
  //   抖音私信没有开放接口，只能在真实 Edge 里点开右上角消息面板操作。
  // ══════════════════════════════════════════════════════════════════

  ctx.tools.register({
    name: 'douyin_dm_list',
    description: '列她抖音的私信会话：谁给她发过消息、有没有未读、最后一句是什么。只读，不点开会话。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          count: { type: 'integer' },
          unreadTotal: { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'integer' },
                name: { type: 'string' },
                preview: { type: 'string' },
                time: { type: 'string' },
                unread: { type: 'integer' },
              },
              required: ['index', 'name'],
            },
          },
        },
        required: ['ok', 'message'],
      },
      render: (_a, v) => text(v),
    },
    async execute() {
      if (dmChannelOff()) return { ok: false, message: DM_OFF_MSG }
      const tab = await openDmTab()
      const r = await listConversations(tab)
      if (!r.ok) return { ok: false, message: r.why || '打不开消息面板' }
      const items = r.items.map((c) => ({ index: c.index, name: c.name, preview: c.preview, time: c.time, unread: c.unread }))
      const unreadTotal = items.reduce((n, c) => n + (c.unread || 0), 0)
      const lines = items.length
        ? items.map((c) => `${c.index + 1}. ${c.name}${c.unread ? `（${c.unread} 条未读）` : ''}${c.time ? ` · ${c.time}` : ''}\n   ${c.preview}`)
        : ['一个会话都没有']
      return {
        ok: true,
        message: `共 ${items.length} 个会话${unreadTotal ? `，未读 ${unreadTotal} 条` : ''}\n\n${lines.join('\n')}`,
        count: items.length,
        unreadTotal,
        items,
      }
    },
  })

  ctx.tools.register({
    name: 'douyin_dm_read',
    description: '打开她抖音的某个私信会话，把里面的对话读出来（谁说的、说了什么）。按序号（从 1 开始，跟 douyin_dm_list 一致）或昵称指定。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: '对方昵称（包含即可）' },
        index: { type: 'integer', description: '第几个会话，从 1 开始；不填默认第 1 个' },
        limit: { type: 'integer', description: '读最近多少条，默认 40' },
      },
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          peer: { type: 'string' },
          messages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                side: { type: 'string' },
                text: { type: 'string' },
              },
              required: ['side', 'text'],
            },
          },
        },
        required: ['ok', 'message'],
      },
      render: (_a, v) => text(v),
    },
    async execute(args) {
      if (dmChannelOff()) return { ok: false, message: DM_OFF_MSG }
      const tab = await openDmTab()
      const open = await openConversation(tab, {
        index: Math.max(0, (Number(args?.index ?? 1) || 1) - 1),
        name: String(args?.name || ''),
      })
      if (!open.ok) return { ok: false, message: open.why || '打不开这个会话' }

      const msgs = await readMessages(tab, Math.max(5, Math.min(100, Number(args?.limit ?? 40) || 40)))
      const lines = msgs.map((m) => {
        if (m.side === 'system') return `· [系统] ${m.text}`
        return `${m.side === 'me' ? '我' : open.name}：${m.text}`
      })
      return {
        ok: true,
        message: `和「${open.name}」的对话，共 ${msgs.length} 条：\n${lines.join('\n') || '（空）'}`,
        peer: open.name,
        messages: msgs.map((m) => ({ side: m.side, text: m.text })),
      }
    },
  })

  ctx.tools.register({
    name: 'douyin_dm_reply',
    description: '回复她抖音的某个私信会话。半自动：把话填进输入框、停在发送按钮前，由用户自己点（send=false）；全自动：直接发（send=true）。会话用 index（从 1 开始）或 name 指定。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: '对方昵称（包含即可）' },
        index: { type: 'integer', description: '第几个会话，从 1 开始；不填默认第 1 个' },
        text: { type: 'string', description: '要发的内容' },
        send: { type: 'boolean', description: 'true = 直接发；false / 不填 = 只填好停在发送按钮前' },
      },
      required: ['text'],
    },
    timeoutMs: 150000,
    isConcurrencySafe: () => false,
    output: { schema: RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      const body = String(args?.text || '').trim()
      if (!body) return { ok: false, message: '内容为空' }
      if (dmChannelOff()) return { ok: false, message: DM_OFF_MSG }

      const tab = await openDmTab()
      const open = await openConversation(tab, {
        index: Math.max(0, (Number(args?.index ?? 1) || 1) - 1),
        name: String(args?.name || ''),
      })
      if (!open.ok) return { ok: false, message: open.why || '打不开这个会话' }

      // 输入框里已经有没发出去的草稿就别覆盖，先说清楚
      const draft = await readInput(tab)
      if (draft) await clearInput(tab)

      const typed = await typeMessage(tab, body)
      if (!typed.ok) return { ok: false, message: typed.why || '没填进输入框' }

      if (!args?.send) {
        return {
          ok: true,
          message: `已经填好并停在发送按钮前，你确认一下点发送就行。\n发给：${open.name}\n内容：${body}`,
          steps: ['半自动：没点发送'],
        }
      }

      const sent = await sendMessage(tab)
      if (!sent.ok) return { ok: false, message: sent.why || '发送没成功' }
      return {
        ok: true,
        message: `已经发给「${open.name}」：${body}`,
        steps: ['全自动：已点发送'],
      }
    },
  })

  // ══════════════════════════════════════════════════════════════════
  // 2026-12-23：把刷到的视频告诉主人 —— 和 B 站那套 share 对齐
  //   dm = 私信给主人；at = 在视频评论区发一条 @ 主人的评论
  //   send=false（默认）只填好停住，等主人自己点；要自动发得显式 send=true
  // ══════════════════════════════════════════════════════════════════
  ctx.tools.register({
    name: 'douyin_share_owner',
    description: '把刷到的抖音视频私信分享给主人。设置页「通用 → 分享给主人（抖音）」里选了「私信」才生效。默认只填好停在发送前（send=false），自动发要显式 send=true。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: '要跟主人说的话，视频链接可以一起写在里面' },
        send: { type: 'boolean', description: 'true = 直接发；false / 不填 = 填好停住等主人点' },
      },
      required: ['text'],
    },
    timeoutMs: 180000,
    isConcurrencySafe: () => false,
    output: { schema: RESULT, render: (_a, v) => text(v) },
    async execute(args) {
      const S = limits().shareToOwner
      const owner = S.ownerName
      // 2026-12-23 实测：抖音网页版评论框根本没有 @ 功能（输入 @ / @主 / @主人 都不弹候选，
      //   页面上也没有 @ 按钮），所以「评论区 @」这条整个作废，只走私信。
      if (String(args?.via || '') === 'at' || S.via === 'at') {
        return { ok: false, message: '抖音网页版评论区没有 @ 功能（我在真页面上测过：输入 @ 不弹任何候选，也没有 @ 按钮），这条走不通。要让他收到，用「私信」——把设置里的分享方式改成「私信给主人」。' }
      }
      const via = ['dm'].includes(String(args?.via || '')) ? String(args.via) : S.via
      if (!S.enabled || via === 'off') {
        return { ok: false, message: '分享方式是「都不」（或者分享开关是关的）。要她分享，去 设置 → 刷视频 → 抖音 → 分享给主人 里选「私信」或「评论区 @」。' }
      }
      if (!owner) return { ok: false, message: '设置里还没填「主人在抖音的昵称」—— 私信要靠它找会话，@ 要用它当名字。' }
      const used = todayShared()
      if (Number(S.dailyMax) > 0 && used >= Number(S.dailyMax)) {
        return { ok: false, message: `今天的分享额度已经用完了（${used}/${S.dailyMax}），明天再说` }
      }
      const body = String(args?.text || '').trim()
      if (!body) return { ok: false, message: '内容是空的' }

      // ── 私信给主人 ────────────────────────────────────────────────
      // 2026-12-23 修（重名风险）：抖音允许重名。旧写法用 includes 模糊匹配，而且命中不到就
      //   退到「列表第一个会话」→ 名字打错或有人同名时会把内容发给陌生人 ✗
      //   现在：先精确同名，再退到包含；**命中 0 个 / 命中多个，一律停手不发**，把候选报上去。
      if (via === 'dm') {
        const tab = await openDmTab()
        const list = await listConversations(tab)
        if (!list.ok) return { ok: false, message: list.why || '打不开私信列表' }
        const exact = list.items.filter((c) => String(c.name || '').trim() === owner)
        const loose = exact.length ? exact : list.items.filter((c) => String(c.name || '').includes(owner))
        if (!loose.length) {
          const top = list.items.slice(0, 8).map((c) => c.name).filter(Boolean)
          return {
            ok: false,
            candidates: top,
            message: `私信列表里没找到「${owner}」，这次没发。\n常见原因：① 昵称差一个字（表情、空格、后缀都算）② 你俩没互相关注或从来没聊过（抖音陌生人不让发私信）。` +
              (top.length ? `\n列表里最近的几个会话是：${top.join('、')}` : ''),
          }
        }
        if (loose.length > 1) {
          return {
            ok: false,
            candidates: loose.map((c) => ({ name: c.name, preview: String(c.preview || '').slice(0, 40) })),
            message: `有 ${loose.length} 个会话都叫「${owner}」——抖音允许重名，我不敢猜是哪个，这次没发。\n` +
              loose.map((c, i) => `${i + 1}. ${c.name}　最近一条：${String(c.preview || '').slice(0, 24) || '（空）'}`).join('\n') +
              `\n\n怎么办：把设置里的名字换成能区分开的那一个（比如带上他名字后面的符号），或者改走「评论区 @」。`,
          }
        }
        const target = loose[0]
        await realClick(tab, target.x, target.y)
        await sleep(2200)
        const opened = await tab.evalJS(`!!document.querySelector('[data-e2e="msg-input"]')`)
        if (!opened) return { ok: false, message: `点了「${target.name}」这个会话但对话区没打开，没发` }
        const open = { ok: true, name: target.name }
        if (await readInput(tab)) await clearInput(tab)
        const typed = await typeMessage(tab, body)
        if (!typed.ok) return { ok: false, message: typed.why || '没填进输入框' }
        if (!args?.send) {
          return { ok: true, message: `已经填好，停在发送按钮前。\n发给：${open.name}\n内容：${body}`, steps: ['半自动：没点发送'] }
        }
        const sent = await sendMessage(tab)
        if (!sent.ok) return { ok: false, message: sent.why || '发送没成功' }
        bumpShared()
        return { ok: true, message: `已经私信给「${open.name}」：${body}`, steps: ['全自动：已点发送'] }
      }

      // 「评论区 @」这条路 2026-12-23 在真机上判死：抖音网页版评论框根本没有 @ 功能
      //   （在真实视频页评论框里输入 @ / @主 / @主人，页面元素总数三次都是 2864，一个节点都没新增，
      //   也找不到任何 aria-label 含"艾特/提到"的按钮），真要 @ 只能在手机 App 手点。
      //   所以上面已经早退拦掉了，这里不再保留 @ 的实现代码。
      return { ok: false, message: '不支持的分享方式' }
    },
  })
}
