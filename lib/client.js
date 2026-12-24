/**
 * dsh-bili-whale —— 客户端半边：DSH「设置」里的 **养鱼** section（完整版）
 *
 * 历史（2026-10-18）：
 *   v1 只放了 6 个字段（owner/persona/作息窗口）→ 主人说"和微信端讲的不一样" ✗。
 *   真因：宿主半边那份独立页面 `settings.html` 有 25 个字段，但它被 DSH 的信任栅栏挡着打不开 ✗，
 *        而 section 是我另写的精简版 ✗ → 两套界面、一个配置，看着像两个插件。
 *   v2（本文件）：把那 25 个字段**按同一份配置结构**搬进 section ✓；渲染改成**数据驱动**
 *                （FIELDS 是唯一真相；加字段只改这个数组 ✓）。
 *
 * 数据流：section ⇄ `/dsh-bili/api/*`（同源 fetch ✓）⇄ `~/.dsh/bili-whale.config.json`
 *         —— 与 bilibili-tools 的 `lib/config.mjs` 读**同一份文件** ✓，不存在"两套配置"。
 *         ⚠️ 保存时提交**整份配置**（load 回来原样改几个键）→ 未显示的字段不会被抹掉 ✓
 */
window.__ModuleLoader__.load({
  // 2026-12-22：包名从 dsh-bili-whale 改为 dsh-whale-cj，这里的 id 必须跟着改，
  // 否则宿主按包名找不到这个客户端模块 → 设置页里整块「养鱼」消失（用户实测踩到）。
  id: "dsh-whale-cj",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const { createElement: h, useCallback, useEffect, useState, useRef } = React;

    const API = "/dsh-bili/api";
    const CSS_TAG = "dsh-whale-cj/section.css";
    const CSS = [
      ".blw{max-width:760px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:6px}",
      ".blw-title{margin:0;font-size:16px;font-weight:500;line-height:24px}",
      ".blw-intro{color:var(--dsw-alias-label-tertiary);margin:0 0 4px;font-size:13px;line-height:20px}",
      ".blw-group{margin-top:14px;font-size:13px;font-weight:600;line-height:20px}",
      ".blw-rows{display:flex;flex-direction:column}",
      ".blw-row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px 20px;padding:10px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);flex-wrap:wrap}",
      ".blw-row:last-child{border-bottom:none}",
      ".blw-row>div:first-child{flex:1;min-width:190px}",
      ".blw-label{font-size:13px;line-height:19px}",
      ".blw-hint{color:var(--dsw-alias-label-tertiary);margin-top:3px;font-size:11.5px;line-height:17px}",
      // 2026-12-22 修「下拉选项只有鼠标悬停到那一行才看得见」：
      //   原来 select 用 background:transparent，Electron 的原生下拉弹层会跟着变透明，
      //   于是选项文字浮在页面上、等于看不见；只有鼠标悬停的系统高亮行才有底色。
      //   给 select 和 option 都补不透明底色即可。
      ".blw-input{background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;color:var(--dsw-alias-label-primary);font-size:12.5px;height:28px;padding:0 8px;min-width:180px;outline:none}",
      ".blw-select{background-color:#f4f4f5;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;color:#17181a;font-size:12.5px;height:28px;padding:0 8px;min-width:180px;outline:none}",
      ".blw-select option{background-color:#fff;color:#17181a}",
      ".blw-input:focus-visible,.blw-select:focus-visible{border-color:var(--dsw-alias-brand-primary)}",
      ".blw-input.blw-wide{min-width:260px}",
      ".blw-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}",
      // 2026-10-25 修：主按钮文字原来写死 #fff —— 深色主题下 brand-primary = #f9fafb（近白），
      //   于是「白底白字」，保存 / 注入人设 / 发 三个按钮只剩一块白，字看不见（对比度 1.05:1）✗
      //   与之配对的 token 是 label-primary-foreground（深色 #0f1115 / 浅色 #fff）✓
      //   兜底 #fff：老版本 DSH 的 brand-primary 是蓝色，没有这个 token 时也仍然可读。
      ".blw-btn{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground,#fff);border:none;border-radius:6px;font-size:12.5px;height:30px;padding:0 12px;cursor:pointer}",
      ".blw-btn:disabled{opacity:.5;cursor:default}",
      ".blw-btn2{background:transparent;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}",
      ".blw-out{white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary);background:rgba(127,127,127,.08);border-radius:8px;padding:10px 12px;max-height:240px;overflow:auto;margin-top:10px}",
      ".blw-err{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;margin-top:8px;white-space:pre-line}",
      ".blw-hint.blw-pre{white-space:pre-line}",
      ".blw-badge{display:inline-block;font-size:11px;line-height:16px;padding:1px 7px;border-radius:999px;background:rgba(127,127,127,.14);color:var(--dsw-alias-label-secondary);margin-left:6px}",
      ".blw-cookie{display:flex;flex-direction:column;gap:8px;min-width:250px}",
      // 2026-12-22：B 站 / 抖音 两个分区
      ".blw-tabs{display:flex;gap:6px;margin:14px 0 4px;border-bottom:1px solid var(--dsw-alias-border-l2);padding-bottom:0}",
      ".blw-tab{background:transparent;border:none;border-bottom:2px solid transparent;color:var(--dsw-alias-label-secondary);font-size:13px;padding:6px 12px;cursor:pointer;margin-bottom:-1px}",
      ".blw-tab.on{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}",
      ".blw-panel{display:none}",
      ".blw-panel.on{display:block}",
      ".blw-status{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin:10px 0 14px}",
      ".blw-status div{background:rgba(127,127,127,.07);border-radius:8px;padding:8px 10px}",
      ".blw-status b{display:block;font-size:11px;color:var(--dsw-alias-label-secondary);font-weight:400;margin-bottom:3px}",
      ".blw-status span{font-size:13px}",
    ].join("");

    // ── 唯一真相：字段清单（加字段只改这里 ✓）────────────────────────────
    //   kind: text | number | list（逗号分隔数组）| switch | select
    const FIELDS = [
      {group:"会话成本",path:["sessionRotateDays"],label:"会话轮换天数",hint:"0 不轮换；开启后在空闲时创建新会话，保留旧会话",kind:"number"},
      {group:"会话成本",path:["personaOncePerSession"],label:"每会话减少重复人设",hint:"默认关闭；成功投递后去重，人设变化会重新注入",kind:"switch"},
      {group:"分享前检查",path:["share","aiCommentGuard"],label:"疑似 AI 评论检查（试用）",hint:"仅主动 @ 分享；按视频缓存 6 小时，超阈值暂缓并推送",kind:"switch"},
      { group: "工具链", path: ["home"], label: "专用会话目录", hint: "已存在目录的绝对路径；留空用默认目录。重启后新建会话生效，已有会话不迁移", kind: "text", wide: true },
      { group: "日记与推送", path: ["listen", "mentionSummary"], label: "主人 @ 请求总结", hint: "默认关闭。开启后处理主人含总结/摘要/概括的新 @，通过消息推送通道发送", kind: "switch" },
      { group: "作息", path: ["night", "allDay"], label: "全天在线（不限时段）", hint: "打开后不按作息窗口，一天 24 小时里随机挑时间刷；醒来次数还是按下面窗口里填的次数相加算，不会变成无限刷", kind: "switch" },
      // 2026-12-24：总开关 —— 主人不想为了关个视频翻到 B 站 / 抖音 两个子页去点两次
      { group: "作息", kind: "videoScope", path: ["__videoScope"], label: "她看不看视频（B 站 + 抖音一起管）", hint: "一处管两边。选「都不看」= B 站和抖音同时停；想分开管就去 B 站 / 抖音 标签里单独调，那两处的开关跟这里是同一份设置，改哪边都一样" },
      // 2026-12-24：评论也做成通用页总开关 —— 同上理由，别为关个评论翻两个子页
      { group: "作息", kind: "commentScope", path: ["__commentScope"], label: "她评不评论（B 站 + 抖音一起管）", hint: "只管「发不发评论」，不管半自动还是全自动——那两档去 B 站 / 抖音 标签里调。选「都不评论」= 两个平台都只看不说；这里的开关和两个子页里的是同一份设置" },
      { group: "作息", path: ["night", "minGapMin"], label: "最小唤醒间隔（分钟）", hint: "默认 10；窗口放不下就少醒几次", kind: "number" },
      { group: "她是谁", path: ["persona", "name"], label: "角色名", hint: "她怎么被称呼", kind: "text" },
      { group: "她是谁", path: ["persona", "ownerTitle"], label: "她怎么称呼你", hint: "例如「主人」", kind: "text" },
      { group: "她是谁", path: ["persona", "selfClaim"], label: "她怎么自称", hint: "例如「我」/「人家」", kind: "text" },
      // 2026-12-23：人设来源可切换 —— 记忆插件正常时用那张大卡；它崩了就自动换成小人设
      { group: "她是谁", path: ["persona", "mode"], label: "人设从哪取", hint: "自动 = 记忆插件那张人设卡优先，读不到就自动换成下面那份小人设（她不会变成没有人设的机器人）；只用小人设 = 省 token，也方便临时换个风格", kind: "select", options: [["auto", "自动（记忆插件优先，崩了用小人设）"], ["small", "只用小人设"]] },

      { group: "你（主人）", path: ["owner", "mid"], label: "主人 UID（B 站）", hint: "填数字 UID，点右边按钮自动查出昵称；也用来认「谁回过她 / 谁点了赞」", kind: "text", lookup: "bili" },
      { group: "你（主人）", path: ["owner", "name"], label: "主人昵称（B 站）", hint: "@ 分享时写进正文，要和 B 站显示的一模一样", kind: "text" },
      { group: "你（主人）", path: ["self", "mid"], label: "她自己 mid", hint: "只读（来自 cookie）", kind: "text", readOnly: true },
      { group: "你（主人）", path: ["self", "name"], label: "她自己昵称", hint: "只读（来自 nav）", kind: "text", readOnly: true },

      { group: "作息", path: ["night", "skipChance"], label: "今晚不看的概率", hint: "0.3 = 三成", kind: "number" },
      { group: "作息", path: ["night", "watchVideo"], label: "看 B 站视频", hint: "关掉之后照常醒来写日记，但不选片、不深读、不收藏、不分享。通用页那个总开关改的也是这一项", kind: "switch" },
      { group: "作息", path: ["night", "maxVideos"], label: "单次醒来观看视频数量", hint: "初筛的候选数；筛完再挑 2–3 条深读", kind: "number" },

      { group: "口味", path: ["preferences", "like"], label: "爱看", hint: "逗号分隔", kind: "list" },
      { group: "口味", path: ["preferences", "dislike"], label: "不爱看", hint: "逗号分隔", kind: "list" },

      // 2026-12-23：B 站抖音共用一个时间窗 —— 主人要求「别分两处，放通用的里」
      { group: "回复时间窗", path: ["replyWindowHours"], label: "只回多久以内的评论/留言（B 站 + 抖音共用）", hint: "默认 24 小时。比这更早的评论、留言、楼中楼一律只记已读、不回；两边的巡检都按这个数走。填 0 = 不限（几年前的旧评论也会被翻出来回，慎用）；最多 8760 小时（一年）", kind: "number", min: 0, max: 8760 },

      { group: "日记与推送", path: ["diary", "push"], label: "推送日记摘要", hint: "关掉 = 她照写两本日记，但不推给你（日记本身不能关 ✓）", kind: "switch" },

      { group: "工具链", path: ["toolsPath"], label: "工具目录", hint: "留空 = 用插件自带的 tools/ 或开发目录", kind: "text", wide: true },

      // ── 抖音分区（2026-12-22）──────────────────────────────────────
      //   和 B 站完全分开：这里改了只影响抖音，不会碰 B 站的作息和口味。
      { group: "抖音", path: ["douyin", "enabled"], label: "启用抖音通道", hint: "关掉后评论类工具直接拒绝；刷视频、看视频仍然可用", kind: "switch" },
      { group: "抖音", path: ["douyin", "mode"], label: "评论模式", hint: "半自动 = 填好停在发送键前等你点；全自动 = 配额允许时自己发。选了半自动，全自动工具会被拒绝", kind: "select", options: [["draft", "半自动（你自己点发送，推荐）"], ["auto", "全自动低配额（自己发）"]] },
      { group: "抖音", path: ["douyin", "dailyMax"], label: "每天最多评论几条", hint: "填多少就是多少，不设上限。抖音对高频评论很敏感，建议 3–8", kind: "number", min: 0 },
      { group: "抖音", path: ["douyin", "gapMinutes"], label: "两条评论至少隔几分钟", hint: "至少隔这么久才发下一条；最少 1 分钟，不设上限", kind: "number", min: 1 },
      { group: "抖音", path: ["douyin", "nightOff"], label: "夜里不发评论", hint: "打开后，下面那个时段内一律不评论", kind: "switch" },
      { group: "抖音", path: ["douyin", "nightFrom"], label: "从几点开始不发", hint: "24 小时制，填 1 表示凌晨 1 点；可填 0–23", kind: "number", min: 0, max: 23 },
      { group: "抖音", path: ["douyin", "nightTo"], label: "到几点恢复", hint: "24 小时制，填 6 表示早上 6 点；可以跨零点（如 23 → 6）；可填 0–24", kind: "number", min: 0, max: 24 },
      { group: "抖音", path: ["douyin", "feedPages"], label: "刷视频默认滚几屏", hint: "1 屏约 6 条，越大越慢；最少 1 屏，不设上限", kind: "number", min: 1 },
      { group: "抖音", path: ["douyin", "frameCount"], label: "每条视频看几张画面", hint: "填 0 = 自动（按视频长短算，平均每 3 秒看一格，6~16 张，短视频少、长视频多）。想看细一点就自己填，不设上限。张数越多看得越全，但也越慢", kind: "number", min: 0 },
      { group: "抖音", path: ["douyin", "gridVision"], label: "画面怎么读出来", hint: "外部视觉 = 把整张九宫格发给视觉模型转成文字，约 10~15 秒、花一点模型钱，但不占她自己的上下文；她自己看 = 只给图片路径，她直接看原图，几秒就好、更准，但会占她自己一点上下文", kind: "select", options: [["api", "外部视觉模型转成文字（快用起来，占额度）"], ["self", "她直接看图片（更快更准，占上下文）"]] },
      { group: "听声音", path: ["douyin", "hear"], label: "听声音（把说的话转成文字）", hint: "打开后看视频会把音轨扒下来转文字，解说、口播、对话都读得到。默认用本机引擎，离线、不花钱", kind: "switch" },
      { group: "听声音", path: ["douyin", "asr", "engine"], label: "听声音用哪个引擎", hint: "本地 = 本机 SenseVoice：离线、免费、音视频不出这台电脑（缺点：不带标点）；云端 = 智谱 GLM-ASR：带标点、快，但要联网按分钟付费；自动 = 本机装好就用本地", kind: "select", options: [["auto", "自动（有本地就用本地）"], ["local", "本地（离线免费）"], ["cloud", "云端（智谱 GLM-ASR）"]] },
      { group: "听声音", path: ["douyin", "asr", "threads"], label: "本地识别用几个线程", hint: "默认 2。这台机器只有 2 核，调大不会更快，反而更卡", kind: "number" },
      { group: "听声音", path: ["douyin", "asr", "punct"], label: "本地识别结果自动加标点", hint: "打开后识别出来的一长串字会自动断句、加，。？；关掉就是原文连成一串", kind: "switch" },
      { group: "听声音", path: ["douyin", "asr", "model"], label: "云端识别模型名", hint: "默认 glm-asr-2512（智谱）。换模型必须兼容 /audio/transcriptions 接口，填错会让云端识别直接失败", kind: "text" },
      { group: "听声音", path: ["douyin", "asr", "apiKey"], label: "云端专用 API Key", hint: "留空 = 借用「视觉引擎」里填的智谱 Key；想单独走一个账号或别家的识别服务，就在这里填", kind: "text", secret: true },
      { group: "抖音", path: ["douyin", "localOcr"], label: "本地读画面文字（字幕/水印）", hint: "用 Windows 自带识别读截图上的字，免费离线、每张约 2.5 秒。实测：对规整的文字（标题、界面、水印）能读，但对抖音那种描边艺术字幕识别很差，所以默认关；想试可以自己打开", kind: "switch" },
      { group: "听声音", path: ["douyin", "hearMaxSeconds"], label: "最多听前多少秒", hint: "默认 180 秒。太长的视频只转前面这段；填 0 或让她「听全片」就是整条都听", kind: "number" },
      { group: "抖音", path: ["douyin", "frameIntervalMs"], label: "每张画面隔多少毫秒", hint: "1000 = 每秒 1 张；500 = 每秒 2 张；250 = 每秒 4 张（越密越接近连续看）。默认 1800；最少 100 毫秒，不设上限", kind: "number", min: 100 },
      // 2026-12-23：别人在她自己的作品下面留言 —— 三档（和 B 站评论区那三档一致）
      // 2026-12-24：看和回分开 —— 这条管"看不看"，下面 replyMode 管"回不回"
      { group: "抖音", path: ["douyin", "readComments"], label: "读她作品下的留言（有新留言就告诉我）", hint: "关掉 = 完全不看，连开 Edge 翻评论都不做；下面「回不回」选了不回也等于完全不看（不读不回）", kind: "switch" },
      { group: "抖音", path: ["douyin", "replyMode"], label: "别人在她作品下留言，她回不回", hint: "不回 = 连读都不读，完全不管（不开 Edge、不占额度）；写好后等审核 = 她把回复填进输入框停住，你点发送；直接回 = 她自己发出去", kind: "select", options: [["off", "不回（也不看）"], ["draft", "写好后等我点发送"], ["auto", "直接回（自己发）"]] },
      { group: "抖音", path: ["douyin", "replyEveryMin"], label: "隔多久去看一次新留言", hint: "默认 30 分钟。每看一次会真的开一次 Edge 逐条翻视频评论，别设太小（最少 5 分钟）", kind: "number" },
      { group: "抖音", path: ["douyin", "replyPosts"], label: "每次看几个作品", hint: "抖音没有「谁评论了我」的通知接口，只能一条条作品翻；翻几个由你定。全部 = 一直翻到底（最多 30 个，很慢，每个约 6–8 秒）", kind: "select", options: [["1", "最近 1 个"], ["3", "最近 3 个"], ["5", "最近 5 个"], ["10", "最近 10 个"], ["0", "全部作品"]] },
      // 2026-12-23：留言回溯时间窗已提到上面「回复时间窗」里，B 站抖音共用一条
      // 2026-12-23：楼中楼 —— 别人在她作品下开了个「楼」，楼里后面这些人说的话要不要也算进来
      { group: "抖音", path: ["douyin", "floorMode"], label: "楼中楼（楼里别人说的话回不回）", hint: "只回直接找她的 = 只看别人直接回她那条；整楼都算 = 别人在她楼下自己聊起来的话也算进来。后者要多点开「展开N条回复」，会明显变慢", kind: "select", options: [["direct", "只回直接找她的（默认）"], ["all", "整楼都算（楼里每条新的都接）"]] },
      { group: "抖音", path: ["douyin", "floorMax"], label: "每次最多点开几个楼", hint: "只有上面选了「整楼都算」才生效。每点开一个楼要等约 2.6 秒，太多会很慢；默认 3", kind: "number" },
      // 2026-12-23：抖音私信三档（和 B 站私信那三档一致）
      { group: "抖音", path: ["douyin", "dmMode"], label: "别人给她发私信，她回不回", hint: "不回 = 连未读都不看；写好后等审核 = 她把话填进输入框停住，你点发送；直接回 = 她自己发出去", kind: "select", options: [["off", "不回（也不看）"], ["draft", "写好后等我点发送"], ["auto", "直接回（自己发）"]] },
      { group: "抖音", path: ["douyin", "dmEveryMin"], label: "隔多久看一次私信", hint: "默认 10 分钟。每看一次会真开一次 Edge、点开右上角消息面板", kind: "number" },
      { group: "抖音", path: ["douyin", "schedule", "enabled"], label: "看抖音视频", hint: "关掉 = 不自己开浏览器刷抖音视频（评论/私信的开关在下面另管）；跟 B 站共用同一个作息窗口。通用页那个总开关改的也是这一项", kind: "switch" },
      { group: "抖音", path: ["douyin", "schedule", "dailyMax"], label: "每天自己刷几次", hint: "默认 2 次；0 = 不自己刷。一次大约看 1–2 条；不设上限", kind: "number", min: 0 },
      { group: "抖音", path: ["douyin", "schedule", "minGapMin"], label: "两次之间至少隔几分钟", hint: "默认 180（3 小时），别让它一直刷；最少 1 分钟，不设上限", kind: "number", min: 1 },
      // 2026-12-23：刷到值得的视频怎么告诉主人（和 B 站那套 share 对齐的三档）
      { group: "抖音", path: ["douyin", "shareToOwner", "enabled"], label: "刷到好视频告诉主人", hint: "打开后，刷到值得的视频会按下面选的方式告诉主人；关掉 = 只看不说", kind: "switch" },
      { group: "抖音", path: ["douyin", "shareToOwner", "via"], label: "分享方式", hint: "只有两种：私信给他（手机抖音会推送，一定送到）、都不（只看不说）。为什么没有「在评论区 @」—— 抖音网页版评论区根本没有 @ 功能，我实测过：输入 @ / @主 / @主人 都不弹任何候选，页面上也没有 @ 按钮。真 @ 只能在手机 App 里手点。", kind: "select", options: [["off", "都不（只看不说）"], ["dm", "私信给主人"]] },
      { group: "抖音", path: ["douyin", "shareToOwner", "ownerName"], label: "主人抖音昵称", hint: "必须和抖音私信列表里显示的名字一模一样。抖音允许重名：列表里有多个同名的，她会停下来把候选列给你、绝不乱发", kind: "text" },
      { group: "抖音", path: ["douyin", "shareToOwner", "dailyMax"], label: "每天最多分享几条", hint: "默认 2 条；0 = 不分享。抖音发评论、私信频率高了容易触发风控，别设太大", kind: "number", min: 0 },
      { group: "视觉引擎", path: ["vision", "enabled"], label: "启用画面识别", hint: "关掉后看视频只读标题和评论，不看画面。开着才用下面的引擎读图", kind: "switch" },
      { group: "视觉引擎", path: ["vision", "concurrency"], label: "同时读几张图", hint: "默认 3。智谱免费档并发上限 5，建议别超过 3，超了会被限流", kind: "number" },
      { group: "视觉引擎", path: ["vision", "engines", 0, "apiKey"], label: "① 智谱 API Key", hint: "已从 modlens 自动搬过来，一般不用动；留空 = 这一路不参与", kind: "text", secret: true },
      { group: "视觉引擎", path: ["vision", "engines", 0, "model"], label: "① 智谱 模型名", hint: "默认 glm-4.5v（实测 4 张并发 8 秒、描述准确）", kind: "text" },
      { group: "视觉引擎", path: ["vision", "engines", 1, "apiKey"], label: "② OpenAI API Key", hint: "没有就留空。国内直连一般需要代理", kind: "text", secret: true },
      { group: "视觉引擎", path: ["vision", "engines", 1, "model"], label: "② OpenAI 模型名", hint: "默认 gpt-4o-mini", kind: "text" },
      { group: "视觉引擎", path: ["vision", "engines", 2, "apiKey"], label: "③ Gemini API Key", hint: "没有就留空。国内直连一般需要代理", kind: "text", secret: true },
      { group: "视觉引擎", path: ["vision", "engines", 2, "model"], label: "③ Gemini 模型名", hint: "默认 gemini-2.0-flash", kind: "text" },
      { group: "视觉引擎", path: ["vision", "engines", 3, "apiKey"], label: "④ Claude API Key", hint: "没有就留空。国内直连一般需要代理", kind: "text", secret: true },
      { group: "视觉引擎", path: ["vision", "engines", 3, "model"], label: "④ Claude 模型名", hint: "默认 claude-3-5-sonnet-latest", kind: "text" },
    ];

    const getPath = (obj, path) => path.reduce((o, k) => (o == null ? undefined : o[k]), obj);
    const setPath = (obj, path, value) => {
      let cur = obj;
      for (let i = 0; i < path.length - 1; i += 1) {
        const k = path[i];
        if (cur[k] == null || typeof cur[k] !== "object") cur[k] = typeof path[i + 1] === "number" ? [] : {};
        cur = cur[k];
      }
      cur[path[path.length - 1]] = value;
    };

    function useStyleOnce() {
      useEffect(() => {
        if (typeof document === "undefined") return;
        if (!document.getElementById(CSS_TAG)) {
          const el = document.createElement("style");
          el.id = CSS_TAG;
          el.textContent = CSS;
          document.head.appendChild(el);
        }
      }, []);
    }

    function Row({ f, cfg, set }) {
      const raw = getPath(cfg, f.path);
      // 2026-12-23：B 站「按 UID 查昵称」按钮的状态（只给 f.lookup === "bili" 的行用）
      const [lookupBusy, setLookupBusy] = useState(false);
      const [lookupMsg, setLookupMsg] = useState("");
      const common = { className: "blw-input" + (f.wide ? " blw-wide" : "") };
      // 2026-10-18 修：list 字段以前"值 = 数组 join、改动 = split 回数组" ✗
      //   → 你一打逗号，join 立刻把它吞掉（输入框里根本打不出逗号 ✗）
      //   现在：本地文本 state 管显示 ✓ 数组只在解析时更新 ✓（逗号能打、末尾逗号也不会乱跳 ✓）
      const [listText, setListText] = useState(Array.isArray(raw) ? raw.join("，") : (raw ?? ""));
      useEffect(() => {
        setListText(Array.isArray(raw) ? raw.join("，") : (raw ?? ""));
      }, [JSON.stringify(raw ?? null)]);
      let control;
      if (f.kind === "list") {
        control = h("input", {
          ...common,
          value: listText,          // ← 显示用本地文本（逗号不会被吞 ✓）
          readOnly: !!f.readOnly,
          onChange: (e) => {
            const v = e.target.value;
            setListText(v);          // 先原样显示（中文逗号、英文逗号、末尾逗号都能打 ✓）
            // 再解析成数组写进配置（空项过滤掉，不会因为末尾逗号多出一个空串 ✓）
            set(f.path, v.split(/[,，]/).map((s) => s.trim()).filter(Boolean));
          },
        });
      } else if (f.kind === "number") {
        // 2026-12-23：把范围直接挂在输入框上（min/max + 悬浮提示），不用再猜能填多少。
        // 只有「几点」这类本身有界限的字段带 max；其余只保底限，填多少存多少。
        control = h("input", { ...common, type: "number", step: "any", value: raw ?? "", readOnly: !!f.readOnly,
          min: f.min, max: f.max,
          title: (f.min != null || f.max != null) ? `可填范围 ${f.min ?? "不限"} — ${f.max ?? "不限"}` : undefined,
          onChange: (e) => set(f.path, e.target.value === "" ? undefined : Number(e.target.value)) });
      } else if (f.kind === "switch") {
        control = h("input", { type: "checkbox", checked: !!raw, disabled: !!f.readOnly,
          onChange: (e) => set(f.path, e.target.checked) });
      } else if (f.kind === "videoScope") {
        // 2026-12-24：通用页的总开关 —— 一次改两个底层字段（B 站 night.watchVideo + 抖音 douyin.schedule.enabled）
        const biliOn = getPath(cfg, ["night", "watchVideo"]) !== false;
        const dyOn = getPath(cfg, ["douyin", "schedule", "enabled"]) !== false;
        const cur = biliOn && dyOn ? "both" : biliOn ? "bili" : dyOn ? "douyin" : "none";
        control = h("select", {
          className: "blw-select",
          value: cur,
          onChange: (e) => {
            const v = e.target.value;
            set(["night", "watchVideo"], v === "both" || v === "bili");
            set(["douyin", "schedule", "enabled"], v === "both" || v === "douyin");
          },
        },
          h("option", { value: "both" }, "都看（B 站 + 抖音）"),
          h("option", { value: "bili" }, "只看 B 站（不看抖音视频）"),
          h("option", { value: "douyin" }, "只看抖音（不看 B 站视频）"),
          h("option", { value: "none" }, "都不看（只回评论 / 私信）"));
      } else if (f.kind === "commentScope") {
        // 2026-12-24：评论总开关 —— B 站看 listen.replyMode（off/draft/auto），抖音看 douyin.enabled
        const biliMode = getPath(cfg, ["listen", "replyMode"]) ?? (getPath(cfg, ["listen", "comment"]) === false ? "off" : "draft");
        const biliOn = biliMode !== "off";
        const dyOn = getPath(cfg, ["douyin", "enabled"]) !== false;
        const cur = biliOn && dyOn ? "both" : biliOn ? "bili" : dyOn ? "douyin" : "none";
        control = h("select", {
          className: "blw-select",
          value: cur,
          onChange: (e) => {
            const v = e.target.value;
            const wantBili = v === "both" || v === "bili";
            const wantDy = v === "both" || v === "douyin";
            if (wantBili !== biliOn) {
              set(["listen", "replyMode"], wantBili ? (biliMode === "off" ? "draft" : biliMode) : "off");
              set(["listen", "comment"], wantBili);
            }
            if (wantDy !== dyOn) set(["douyin", "enabled"], wantDy);
          },
        },
          h("option", { value: "both" }, "都评论（B 站 + 抖音）"),
          h("option", { value: "bili" }, "只评论 B 站（抖音只刷不发）"),
          h("option", { value: "douyin" }, "只评论抖音（B 站只看不评）"),
          h("option", { value: "none" }, "都不评论（只看、只记）"));
      } else if (f.kind === "select") {
        // 2026-12-22：options 支持 ["值","显示名"] 这种成对写法，老的纯字符串仍然兼容
        control = h("select", { className: "blw-select", value: raw ?? "", disabled: !!f.readOnly,
          onChange: (e) => set(f.path, e.target.value) },
          f.options.map((o) => Array.isArray(o)
            ? h("option", { key: o[0], value: o[0] }, o[1])
            : h("option", { key: o, value: o }, o)));
      } else {
        control = h("input", { ...common, value: raw ?? "", readOnly: !!f.readOnly,
          type: f.secret ? "password" : "text", autoComplete: "off", placeholder: f.secret ? "没填就是空的" : "",
          onChange: (e) => set(f.path, e.target.value) });
      }
      // 2026-12-23：填了 UID 之后按一下就能把昵称查出来自动填上（B 站公开接口，不用登录）
      if (f.lookup === "bili") {
        control = h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
          control,
          h("button", {
            className: "blw-btn",
            type: "button",
            disabled: lookupBusy,
            onClick: async () => {
              const mid = String(getPath(cfg, ["owner", "mid"]) ?? "").trim();
              if (!/^\d{1,20}$/.test(mid)) { setLookupMsg("✗ 先把 UID 填成数字"); return; }
              setLookupBusy(true); setLookupMsg("");
              try {
                const r = await fetch(`${API}/lookup/bili?mid=${encodeURIComponent(mid)}`, { headers: { accept: "application/json" } });
                const j = await r.json();
                if (j.ok) { set(["owner", "name"], j.name); setLookupMsg(`✓ 查到：${j.name}（记得点保存）`); }
                else setLookupMsg("✗ " + (j.error || "查不到"));
              } catch (e) { setLookupMsg("✗ 网络不通，连不上 B 站"); }
              setLookupBusy(false);
            },
          }, lookupBusy ? "查询中…" : "按 UID 查昵称"),
          lookupMsg ? h("span", { className: "blw-hint", style: { margin: 0 } }, lookupMsg) : null);
      }
      return h("div", { className: "blw-row" },
        h("div", null,
          h("div", { className: "blw-label" }, f.label, f.readOnly ? h("span", { className: "blw-badge" }, "只读") : null),
          f.hint ? h("div", { className: "blw-hint" }, f.hint) : null),
        control);
    }

    // ── 作息窗口编辑器（2026-10-18 主人画的草图）─────────────────────────
    //   ①  07:00 – 09:00   （醒来 1 次）   [x]
    //   ②  17:00 – 18:00   （醒来 1 次）   [x]
    //   [ + 添加窗口 ]
    //   每个窗口自带"醒来几次"；保存时把总和写回 night.maxWakesPerDay（工具链读它 ✓）
    const NUMS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧"];
    function WindowsEditor({ cfg, set }) {
      const wins = getPath(cfg, ["night", "windows"]);
      const allDay = getPath(cfg, ["night", "allDay"]) === true;
      const list = Array.isArray(wins) ? wins : [];
      const upd = (i, patch) => set(["night", "windows"], list.map((w, j) => (j === i ? { ...w, ...patch } : w)));
      const del = (i) => set(["night", "windows"], list.filter((_, j) => j !== i));
      const add = () => set(["night", "windows"], [...list, { start: "20:00", end: "22:00", wakes: 1 }]);
      const timeInput = (v, onChange) =>
        h("input", { className: "blw-input", style: { width: "86px", minWidth: "86px" }, value: v ?? "", onChange: (e) => onChange(e.target.value) });
      return h("div", null,
        allDay
          ? h("div", { className: "blw-hint", style: { marginBottom: "8px", color: "var(--dsw-alias-label-secondary)" } },
              "已开启「全天在线」：下面的窗口暂时不生效，一天 24 小时里都会随机挑时间刷；关掉那个开关就恢复按窗口走 ✓")
          : null,
        h("div", { className: "blw-rows" },
          list.length === 0
            ? h("div", { className: "blw-hint" }, "（没有窗口 = 永远不醒；至少加一个）")
            : list.map((w, i) =>
                h("div", { className: "blw-row", key: i },
                  h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
                    h("span", { className: "blw-hint", style: { minWidth: "18px" } }, NUMS[i] ?? String(i + 1)),
                    timeInput(w.start, (v) => upd(i, { start: v })),
                    h("span", { className: "blw-hint" }, "–"),
                    timeInput(w.end, (v) => upd(i, { end: v })),
                    h("span", { className: "blw-hint" }, "醒来"),
                    h("input", { className: "blw-input", style: { width: "56px", minWidth: "56px" }, type: "number", min: 1,
                      value: w.wakes ?? 1, onChange: (e) => upd(i, { wakes: Number(e.target.value) || 1 }) }),
                    h("span", { className: "blw-hint" }, "次")),
                  h("button", { className: "blw-btn blw-btn2", disabled: !allDay && list.length <= 1, onClick: () => del(i), title: "删掉这个窗口" }, "×"))),
        h("div", { style: { marginTop: "8px" } },
          h("button", { className: "blw-btn blw-btn2", onClick: add }, "+ 添加窗口"))));
    }

    // ── 开关行（复选框 + 说明）──────────────────────────────────────────
    function SwitchRow({ label, hint, value, onChange, disabled }) {
      return h("div", { className: "blw-row" },
        h("div", null,
          h("div", { className: "blw-label" }, label),
          hint ? h("div", { className: "blw-hint" }, hint) : null),
        h("input", { type: "checkbox", checked: !!value, disabled: !!disabled, onChange: (e) => onChange(e.target.checked) }));
    }

    // ── 【分享评论】（主动 @ 你）· 2026-10-18 主人给的排版 ────────────────
    function ShareEditor({ cfg, set }) {
      const s = cfg.share ?? {};
      const daily = cfg.quota?.shareDaily ?? 3;
      // 2026-10-19：分享方式二选一 —— comment=评论区公开 @ / dm=私信给你（必须带视频链接）
      const via = s.via === "dm" ? "dm" : "comment";
      const viaRadio = ([value, label, hint]) =>
        h("label", { key: value, style: { display: "flex", alignItems: "flex-start", gap: "8px", marginBottom: "10px", cursor: "pointer" } },
          h("input", { type: "radio", name: "blw-share-via", checked: via === value, style: { marginTop: "3px" }, onChange: () => set(["share", "via"], value) }),
          h("div", null,
            h("div", { className: "blw-label" }, label),
            h("div", { className: "blw-hint" }, hint)));
      return h("div", null,
        h("div", { className: "blw-group" }, "分享（主动告诉你 · 二选一）"),
        h("div", { className: "blw-rows" },
          h(SwitchRow, { label: "开启", hint: "关掉 = 她只看不说 ✓", value: s.enabled !== false, onChange: (v) => set(["share", "enabled"], v) }),
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "分享方式（二选一）"),
              h("div", { className: "blw-hint" }, "只在「有值得分享的」时才发；一条都不值得就一条都不发 ✓")),
            h("div", null,
              viaRadio(["comment", "评论区 @ 你", "在视频评论区发一条带 @ 的公开评论 ✓（原功能 · 别人也看得到）"]),
              viaRadio(["dm", "B站私信", "不发公开评论 ✗ 直接把分享内容 + 视频链接私信给你 ✓（更干净 ✓ 需要互关 ✓）"]))),
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "每天上限"),
              h("div", { className: "blw-hint" }, via === "dm"
                ? "私信：一天只锁定你一个收信人 ✓ 条数不限 ✓"
                : "同一视频 7 天内一次 · 只从「深读过的」里挑 · 调大时会弹警告")),
            h("input", { className: "blw-input", style: { width: "80px", minWidth: "80px" }, type: "number", min: 0,
              value: daily, onChange: (e) => set(["quota", "shareDaily"], Number(e.target.value)) }))));
    }

    // ── 【全天监听】（别人找她）· 2026-10-18 主人给的排版 ──────────────────
    function ListenEditor({ cfg, set }) {
      const L = cfg.listen ?? {};
      // 2026-12-23：评论/私信回复三档（off / draft / auto）；旧布尔字段自动映射，别把老配置读成空
      const replyMode = L.replyMode ?? (L.comment === false ? "off" : "draft");
      const dmMode = L.dmMode ?? (L.dm ? "auto" : "off");
      const sel = (value, options, onChange) =>
        h("select", { className: "blw-select", value, onChange: (e) => onChange(e.target.value) },
          options.map(([v, label]) => h("option", { key: v, value: v }, label)));
      const num = (value, onChange, w = "70px") =>
        h("input", { className: "blw-input", style: { width: w, minWidth: w }, type: "number", min: 0, value: value ?? "", onChange: (e) => onChange(Number(e.target.value)) });
      return h("div", null,
        h("div", { className: "blw-group" }, "全天监听（别人找她）"),
        h("div", { className: "blw-rows" },
          // 2026-12-24：看和回分开
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "读 B 站评论（有新留言先告诉我）"),
              h("div", { className: "blw-hint" }, "关掉 = 连「回复我的 / @我的」都不查；下面「评论回复」选了「不回」也等于完全不看（不读不回，不占额度）")),
            h("input", { type: "checkbox", checked: L.readComments !== false, onChange: (e) => set(["listen", "readComments"], e.target.checked) })),
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "评论回复"),
              h("div", { className: "blw-hint" }, "查「回复我的 / @我的」：别人留言时，不回（连读都不读）/ 先给我审 / 她自己直接回")),
            sel(replyMode, [
              ["off", "不回（也不看，完全不碰）"],
              ["draft", "审核后回（先给我看）"],
              ["auto", "直接回"],
            ], (v) => { set(["listen", "replyMode"], v); set(["listen", "comment"], v !== "off"); })),
          // 2026-10-24 主人要求去掉「查一次间隔」这个输入框：
          //   填了也不准 —— 实际节奏为配置间隔，加上失败退避和平台暂停，
          //   那个框给的是"承诺值"，跟真实行为对不上。节奏交给代码，不再暴露 ✓

          // 2026-12-23：检查范围可调（B站 走官方通知，翻几页 = 往回查多远）
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "检查范围"),
              h("div", { className: "blw-hint" }, "B站 有官方通知接口，翻几页消息就等于往回查多远。全部 = 一直翻到翻不动（最多 5 页、100 条）")),
            sel(String(L.replyPages ?? 1), [
              ["1", "最近一页（20 条）"],
              ["2", "最近两页（40 条）"],
              ["3", "最近三页（60 条）"],
              ["0", "全部（最多 100 条）"],
            ], (v) => set(["listen", "replyPages"], Number(v)))),

          // 2026-12-23：时间窗已提到「回复时间窗」通用项，B 站抖音共用

          h("div", { className: "blw-row" },
            h("div", null, h("div", { className: "blw-label" }, "只回"), h("div", { className: "blw-hint" }, "哪种通知算「找她」")),
            sel(L.scope ?? "both", [["both", "直接回我的 + @我的"], ["reply", "只回直接回我的"]], (v) => set(["listen", "scope"], v))),
          // 2026-12-23：楼中楼 —— 别人在她评论下开了个楼，楼里后面这些人说的话要不要也算进来
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "楼中楼（楼里别人说的话回不回）"),
              h("div", { className: "blw-hint" }, "只回直接找她的 = 别人回她哪句就只看那句；整楼都算 = 同一个楼里别人之间新聊的也一并接。后者要多回读接口，楼多时更慢，也更容易撞限流")),
            sel(String(L.floorMode ?? "direct"), [
              ["direct", "只回直接找她的（默认）"],
              ["all", "整楼都算（楼里每条新的都接）"],
            ], (v) => set(["listen", "floorMode"], v))),
          h(SwitchRow, { label: "同一个人最多只回一条", hint: "30 天内只回一次同一人（默认开 ✓）", value: L.oncePerPerson !== false, onChange: (v) => set(["listen", "oncePerPerson"], v) }),
          h(SwitchRow, { label: "全天（我睡着时也回）", hint: "关掉 = 只在她醒着的窗口里回 ✓", value: !!L.allDay, onChange: (v) => set(["listen", "allDay"], v) }),

          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "私信回复（目前只认你）"),
              h("div", { className: "blw-hint" }, "陌生人私信不看；你自己发来的私信按这个档位回。默认每 60 秒检查一次")),
            sel(dmMode, [
              ["off", "不回"],
              ["draft", "审核后回（先给我看）"],
              ["auto", "直接回"],
            ], (v) => { set(["listen", "dmMode"], v); set(["listen", "dm"], v !== "off"); })),
          h(SwitchRow, { label: "直播间监听", hint: "蹲直播间弹幕里有没有叫她", value: !!L.live, onChange: (v) => set(["listen", "live"], v) }),
          h("div", { className: "blw-row" },
            h("div", null, h("div", { className: "blw-label" }, "直播间房间号"), h("div", { className: "blw-hint" }, "留空 = 不蹲直播")),
            h("input", { className: "blw-input", style: { width: "120px", minWidth: "120px" }, value: L.liveRoom ?? "", placeholder: "例如 12345", onChange: (e) => set(["listen", "liveRoom"], e.target.value) })),
          h("div", { className: "blw-row" },
            h("div", null, h("div", { className: "blw-label" }, "直播间只回"), h("div", { className: "blw-hint" }, "只回主人 = 观众的一律不理；只回艾特她的 = 只看有没有人叫她")),
            sel(L.liveScope ?? "owner", [["owner", "只回主人"], ["mention", "只回艾特她的"]], (v) => set(["listen", "liveScope"], v)))),
        h("div", { className: "blw-out" },
          "【风控护栏 · 不可关】撞到 12015 / 12051 / 10031 → 立刻停监听 + 报你\n" +
          "【权限说明 · 只读】这一轮只注册只读工具；「发评论」必须显式打开；\n不注册：上传视频、发动态、私信、抓全站"));
    }

    // ── 【待审核】（2026-10-18 主人选 B 档：她的回复先给你看，你点「发」才发）──────
    function PendingEditor() {
      const [items, setItems] = useState([]);
      const [busy, setBusy] = useState("");
      const [msg, setMsg] = useState("");

      const load = useCallback(async () => {
        try { const r = await fetch(`${API}/pending`, { headers: { accept: "application/json" } }); const j = await r.json(); setItems(j.items ?? []) } catch {}
      }, []);
      useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t) }, [load]);

      const act = async (id, what) => {
        setBusy(id + what); setMsg("");
        try {
          const r = await fetch(`${API}/pending/${what}`, {
            method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ id }),
          });
          const j = await r.json().catch(() => ({}));
          setMsg(j.ok
            ? (what === "approve" ? `✓ 已发出${j.rpid ? " · rpid=" + j.rpid : ""}` : "✓ 已删掉（也记了一笔「否」✓）")
            : `✗ ${j.error ?? "失败"}`);
          await load();
        } catch (e) { setMsg("✗ " + e.message) } finally { setBusy("") }
      };

      return h("div", null,
        h("div", { className: "blw-group" }, "待审核" + (items.length ? `（${items.length} 条）` : "")),
        h("div", { className: "blw-hint", style: { marginTop: "2px" } }, "她回复别人之前，草稿先到这儿 —— 你点「发」才发 ✓（否掉也会记一笔，她会学着改 ✓）"),
        h("div", { className: "blw-rows" },
          items.length === 0
            ? h("div", { className: "blw-hint", style: { padding: "8px 0" } }, "（队列是空的 ✓）")
            : items.map((x) => h("div", { className: "blw-row", key: x.id },
              h("div", null,
                h("div", { className: "blw-label" }, `→ ${x.who || "对方"}`, h("span", { className: "blw-badge" }, String(x.at ?? "").slice(5, 16).replace("T", " "))),
                x.src ? h("div", { className: "blw-hint" }, `他说：${String(x.src).slice(0, 80)}`) : null,
                h("div", { className: "blw-hint", style: { color: "var(--dsw-alias-label-primary)", marginTop: "4px" } }, `你要回：${x.message}`)),
              h("div", { style: { display: "flex", gap: "6px" } },
                h("button", { className: "blw-btn", disabled: !!busy, onClick: () => act(x.id, "approve") }, busy === x.id + "approve" ? "发出中…" : "发"),
                h("button", { className: "blw-btn blw-btn2", disabled: !!busy, onClick: () => act(x.id, "reject") }, "删"))))),
        msg ? h("div", { className: msg.startsWith("✓") ? "blw-hint" : "blw-err" }, msg) : null);
    }

    // ── 【消息推送】（她看完一轮，把摘要送到哪）· 2026-10-18 主人给的排版 ──────
    function NotifyEditor({ cfg, set, save }) {
      const n = cfg.notify ?? {};
      // 旧配置里可能是 stdout / file → 界面上按「不推送」显示（不误导 ✓），选新方式时会被覆盖 ✓
      const type = ["none", "desktop", "dm", "webhook", "command"].includes(n.type) ? n.type : "none";
      const [testing, setTesting] = useState(false);
      const [testOut, setTestOut] = useState("");
      const setType = (v) => set(["notify", "type"], v);
      const radio = ([value, label]) =>
        h("label", { key: value, style: { display: "inline-flex", alignItems: "center", gap: "6px", marginRight: "14px", cursor: "pointer", fontSize: "13px" } },
          h("input", { type: "radio", name: "blw-notify", checked: type === value, onChange: () => setType(value) }),
          label);
      const test = async () => {
        setTesting(true); setTestOut("…正在保存设置（测试前先落盘 ✓）\n");
        try {
          // 2026-10-19：测试前**先保存** ✓
          //   以前测试读的是磁盘上的旧配置 → "点了别的单选、测试却还发到旧通道" ✗
          //   现在"你看到的就是你测的" ✓
          await save();
          const r = await fetch(`${API}/notify-test`, { method: "POST", headers: { accept: "application/json" } });
          const j = await r.json().catch(() => ({}));
          setTestOut((j.ok ? "✓ 已发送（设置已自动保存 ✓）\n" : "✗ 失败（设置已自动保存 ✓）\n") + (j.out || "") + (j.err ? "\n" + j.err : ""));
        } catch (e) { setTestOut("✗ " + e.message); } finally { setTesting(false); }
      };
      const box = { className: "blw-out", style: { marginTop: "8px" } };
      return h("div", null,
        h("div", { className: "blw-group" }, "消息推送"),
        h("div", { className: "blw-hint", style: { marginTop: "2px" } }, "她看完一轮，把摘要送到哪？"),
        h("div", { className: "blw-rows" },
          h("div", { className: "blw-row" },
            h("div", null, h("div", { className: "blw-label" }, "方式"),
              h("div", { className: "blw-hint" }, "不推送 = 只写日记与事件流")),
            h("div", null, ["none", "desktop", "dm", "webhook", "command"].map((v, i) =>
              radio([v, ["不推送", "桌面通知", "B站私信", "Webhook", "自定义命令"][i]])))),

          type === "webhook" ? h("div", null,
            h("div", { className: "blw-row" },
              h("div", null, h("div", { className: "blw-label" }, "Webhook 地址"),
                h("div", { className: "blw-hint" }, "飞书 / 钉钉 / 企业微信 / QQ机器人 / WorkBuddy —— 把机器人给的地址贴进来就行（报文按域名自动适配 ✓）")),
              h("input", { className: "blw-input blw-wide", style: { minWidth: "300px" }, value: n.url ?? "", placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/…", onChange: (e) => set(["notify", "url"], e.target.value) })),
            h("div", { className: "blw-row" },
              h("div", null, h("div", { className: "blw-label" }, "模板"),
                h("div", { className: "blw-hint" }, "纯文本最稳；飞书/钉钉选 markdown 会漂亮一些")),
              h("select", { className: "blw-select", value: n.template ?? "text", onChange: (e) => set(["notify", "template"], e.target.value) },
                h("option", { value: "text" }, "纯文本"),
                h("option", { value: "markdown" }, "markdown")))) : null,

          type === "command" ? h("div", { className: "blw-row" },
            h("div", null, h("div", { className: "blw-label" }, "自定义命令"),
              h("div", { className: "blw-hint" }, "cmd = 可执行文件（如 node.exe）；消息**自动作为最后一个参数**传进去 ✓"),
              h("div", { className: "blw-hint" }, "⚠️ 不再支持 $MSG（2026-10-18 弃用：走 shell 有命令注入风险 ✗）")),
            h("input", { className: "blw-input blw-wide", style: { minWidth: "300px" }, value: n.cmd ?? "", placeholder: 'C:\\path\\to\\node.exe', onChange: (e) => set(["notify", "cmd"], e.target.value) }),
            h("div", { className: "blw-hint", style: { marginTop: "6px" } }, "参数（JSON 数组，可留空；比如 [\"C:/path/to/cli.js\"]）"),
            h("input", {
              className: "blw-input blw-wide", style: { minWidth: "300px" },
              value: JSON.stringify(n.args ?? []),
              onChange: (e) => {
                try { const v = JSON.parse(e.target.value); set(["notify", "args"], Array.isArray(v) ? v : []) } catch {}
              },
              placeholder: '["C:/path/to/cli.js"]',
            })) : null),

        h("div", { className: "blw-actions", style: { borderTop: "none", marginTop: "8px", paddingTop: "0" } },
          h("button", { className: "blw-btn blw-btn2", onClick: test, disabled: testing }, testing ? "发送中…" : "发条测试"),
          type === "none" ? h("span", { className: "blw-hint" }, "（方式=不推送时，测试只验证命令能跑通）") : null),
        testOut ? h("div", box, testOut) : null);
    }

    function QrLogin({ disabled, onAccount, onActiveChange }) {
      const [qr, setQr] = useState(null);
      const [error, setError] = useState("");
      const flow = useRef({ generation: 0, id: null, timer: null });
      const call = async (name, body = {}) => {
        const response = await fetch(`${API}/auth/qr/${name}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) throw new Error(result.error || "登录操作失败，请重试。");
        return result;
      };
      const cancel = () => {
        flow.current.generation++;
        clearTimeout(flow.current.timer);
        const id = flow.current.id;
        flow.current.id = null;
        if (id) void call("cancel", { id }).catch(() => {});
      };
      useEffect(() => () => cancel(), []);
      const start = async () => {
        cancel(); setError(""); setQr({ status: "starting" });
        const generation = flow.current.generation;
        try {
          const initial = await call("start");
          if (generation !== flow.current.generation) {
            void call("cancel", { id: initial.id }).catch(() => {}); return;
          }
          flow.current.id = initial.id;
          setQr(initial);
          const poll = async () => {
            try {
              const result = await call("poll", { id: initial.id });
              if (generation !== flow.current.generation) return;
              setQr(result);
              if (result.status === "success") {
                onAccount(result.account);
                flow.current.id = null;
              } else if (["waiting", "scanned"].includes(result.status)) {
                flow.current.timer = setTimeout(poll, 2000);
              }
            } catch (e) {
              if (generation !== flow.current.generation) return;
              cancel(); setError(e.message); setQr({ status: "error" });
            }
          };
          flow.current.timer = setTimeout(poll, 2000);
        } catch (e) {
          if (generation === flow.current.generation) { setError(e.message); setQr({ status: "error" }); }
        }
      };
      const active = ["starting", "waiting", "scanned"].includes(qr?.status);
      useEffect(() => {
        onActiveChange(active);
        return () => onActiveChange(false);
      }, [active, onActiveChange]);
      const status = {
        starting: "正在生成二维码…", waiting: "用哔哩哔哩 App 扫码登录。",
        scanned: "已扫码，请在手机上确认。", expired: "二维码已过期，请重新生成。",
        cancelled: "已取消，原登录态未改变。",
        success: qr?.account ? `已登录：${qr.account.name}（mid ${qr.account.mid}）` : "",
      }[qr?.status];
      return h("div", { className: "blw-cookie" },
        qr?.image ? h("img", { src: qr.image, alt: "B 站登录二维码", width: 220, height: 220 }) : null,
        status ? h("div", { className: "blw-hint", role: "status" }, status) : null,
        error || qr?.error ? h("div", { className: "blw-err", role: "alert" }, error || qr.error) : null,
        qr?.account?.warn ? h("div", { className: "blw-err" }, qr.account.warn) : null,
        h("div", { style: { display: "flex", gap: "8px" } },
          h("button", { className: "blw-btn", onClick: start, disabled: disabled || active }, qr ? "重新生成二维码" : "扫码登录"),
          active ? h("button", { className: "blw-btn blw-btn2", onClick: () => { cancel(); setQr({ status: "cancelled" }); } }, "取消登录") : null));
    }

    function BiliWhaleSection() {
      useStyleOnce();
      const [cfg, setCfg] = useState(null);
      const [savedJson, setSavedJson] = useState("");   // 2026-10-19：用来判断"有没有未保存的改动" ✓
      const [out, setOut] = useState("");
      const [err, setErr] = useState("");
      const [busy, setBusy] = useState("");
      const [ck, setCk] = useState({ sessdata: "", bili_jct: "", buvid3: "" });
      const [ckMsg, setCkMsg] = useState("");
      const [qrActive, setQrActive] = useState(false);
      // 2026-10-21：她专属的人设（~/.bili-ai/persona.md）—— 自由输入 + 注入 ✓
      const [personaText, setPersonaText] = useState("");
      const [personaMsg, setPersonaMsg] = useState("");
      const [personaBytes, setPersonaBytes] = useState(0);
      // 2026-12-23：记忆库里那张人设卡的信息（有就说明她实际用的是它，不是下面这个框）
      const [personaMem, setPersonaMem] = useState(null);
      // 2026-12-23：当前实际生效的是哪一档人设（memory-global / memory / file / small / small-custom）
      const [personaActive, setPersonaActive] = useState(null);

      // ── 抖音分区状态（2026-12-22）─────────────────────────────────
      //   ★ 必须放在 `if (!cfg) return …` 早返回【之前】★
      //   踩过的坑：一开始写在下面（ci 附近），首次渲染 cfg 还是 null → 在这里就 return 了，
      //   这 4 个 useState 没执行；拿到配置后的第二次渲染又执行了 → hook 数量从 N 变 N+4
      //   → React 报 #310（Rendered more hooks than during the previous render）→ 设置页整块白屏。
      const [tab, setTab] = useState("common");
      const [dySt, setDySt] = useState(null);
      const [dyErr, setDyErr] = useState("");
      const [dyBusy, setDyBusy] = useState("");
      const [dyMsg, setDyMsg] = useState("");
      const loadDy = useCallback(() => {
        fetch(`${API}/douyin`, { headers: { accept: "application/json" } })
          .then((r) => r.json())
          .then((d) => { if (d && d.ok) { setDySt(d); setDyErr(""); } else setDyErr((d && d.error) || "读取失败") })
          .catch((e) => setDyErr(String((e && e.message) || e)));
      }, []);
      const launchDy = useCallback(async () => {
        setDyBusy("launch"); setDyMsg("");
        try {
          const r = await fetch(`${API}/douyin/launch`, { method: "POST", headers: { accept: "application/json" } });
          const d = await r.json().catch(() => ({}));
          setDyMsg(d.ok ? ("✓ " + (d.message || "已打开抖音窗口")) : ("✗ " + (d.error || "打开失败")));
          if (d.ok) setTimeout(loadDy, 1500);
        } catch (e) { setDyMsg("✗ " + String((e && e.message) || e)); }
        setDyBusy("");
      }, [loadDy]);
      useEffect(() => { loadDy(); }, [loadDy]);
      const dyq = dySt && dySt.quota;

      const load = useCallback(async () => {
        setErr("");
        try {
          const r = await fetch(`${API}/settings`, { headers: { accept: "application/json" } });
          if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 403 ? "（被信任栅栏拒绝）" : ""}`);
          const j = await r.json();
          setCfg(j.config ?? {});
          setSavedJson(JSON.stringify(j.config ?? {}));
          // 人设单独一个文件，顺手读一下 ✓
          try {
            const pr = await fetch(`${API}/persona`, { headers: { accept: "application/json" } });
            if (pr.ok) { const pj = await pr.json(); setPersonaText(pj.text ?? ""); setPersonaBytes(pj.bytes ?? 0); setPersonaMem(pj.memory ?? null); setPersonaActive(pj.active ?? null); }
          } catch {}
        } catch (e) { setErr(`读取配置失败：${e.message}`); }
      }, []);

      useEffect(() => { load(); }, [load]);

      const set = (path, value) => setCfg((c) => {
        const next = JSON.parse(JSON.stringify(c ?? {}));
        setPath(next, path, value);
        return next;
      });

      const save = async () => {
        setBusy("save"); setErr(""); setOut("");
        try {
          const wins = cfg?.night?.windows ?? [];
          const total = Math.max(1, wins.reduce((s, w) => s + (Number(w.wakes) || 1), 0));
          const body = { ...(cfg ?? {}), night: { ...(cfg?.night ?? {}), maxWakesPerDay: total } };
          const r = await fetch(`${API}/settings`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            // 2026-10-18：宿主现在两种都收 ✓，这里显式包一层最稳（以前发裸对象 → 宿主 merge 到 {}
            body: JSON.stringify({ config: body }),
          });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
          setOut(`✓ 已保存${j.warn ? `\n⚠️ ${j.warn}` : ""}\n配置：${j.configPath ?? "~/.dsh/bili-whale.config.json"}`);
          if (j.config) { setCfg(j.config); setSavedJson(JSON.stringify(j.config)); }
          // 2026-12-23：保存后重拉一次抖音状态。顶部「今日已评 X / Y」原来只在打开页面时读一次，
          // 改完「每天最多评论几条」保存后还挂着旧数字，看着就像「改了不生效」。
          await loadDy();
        } catch (e) { setErr(`保存失败：${e.message}`); } finally { setBusy(""); }
      };

      const injectPersona = async () => {
        setBusy("persona"); setPersonaMsg("");
        try {
          const r = await fetch(`${API}/persona`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ text: personaText }),
          });
          const j = await r.json();
          if (!r.ok || !j.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
          setPersonaBytes(j.bytes ?? 0);
          setPersonaMsg(j.detail ?? "✓ 已注入");
        } catch (e) { setPersonaMsg("✗ " + e.message); }
        finally { setBusy(""); }
      };

      const deps = async () => {
        setBusy("deps"); setErr(""); setOut("检查中…");
        try {
          const r = await fetch(`${API}/deps`, { headers: { accept: "application/json" } });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
          const lines = (j.items ?? []).map((i) => `${i.ok ? "✓" : "✗"} ${i.name} — ${i.detail ?? ""}`);
          const schedulerOk = j.scheduler?.ok === true;
          lines.push(`${schedulerOk ? "✓" : "✗"} 生物钟 — ${j.scheduler?.reason ?? "未返回调度器状态"}`);
          if (j.error) lines.push(j.error);
          // 2026-10-19：体检后顺手重读配置 ✓ 不然「她自己 mid/昵称」那两格永远显示旧值 ✗
          if (j.self) lines.push("", `她自己：${j.self.name}（mid ${j.self.mid}）✓`);
          await load();
          setOut([...lines, "", j.ok && schedulerOk ? "全部可用 ✓" : "有项不可用 ✗"].join("\n"));
        } catch (e) { setErr(`依赖体检失败：${e.message}`); } finally { setBusy(""); }
      };

      const saveCookie = async () => {
        setBusy("cookie"); setErr(""); setCkMsg("");
        try {
          const r = await fetch(`${API}/cookie`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify(ck),
          });
          const j = await r.json().catch(() => ({}));
          if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
          setCkMsg(`✓ ${j.detail ?? "已写入"}` + (j.warn ? `\n${j.warn}` : ""));   // 永不回显 cookie ✓（warn 要说出来 ✗ 不然等于没查）
          setCk({ sessdata: "", bili_jct: "", buvid3: "" });
          if (j.self) updateAccount(j.self);
        } catch (e) { setCkMsg(`✗ ${e.message}`); } finally { setBusy(""); }
      };

      const updateAccount = ({ mid, name }) => {
        const self = { mid, name };
        setCfg((current) => ({ ...current, self }));
        setSavedJson((current) => current ? JSON.stringify({ ...JSON.parse(current), self }) : current);
      };

      if (!cfg) {
        return h("div", { className: "blw" },
          h("h3", { className: "blw-title" }, "刷视频"),
          err ? h("div", { className: "blw-err" }, err) : h("div", { className: "blw-hint" }, "读取中…"));
      }

      const groups = [];
      for (const f of FIELDS) {
        let g = groups.find((x) => x.name === f.group);
        if (!g) { g = { name: f.group, fields: [] }; groups.push(g); }
        g.fields.push(f);
      }
      // 渲染顺序（2026-10-22 主人定，见下面的 GROUP_ORDER）：
      //   她是谁 → 你（主人）→ 口味 → 作息 →【分享评论 + 全天监听】→ 日记与推送 → 消息推送 → 工具链
      // 2026-10-21：人设块 —— 挂在「她是谁」那一组下面 ✓（主人要求放这三个字段下面）
      // 2026-12-23：三层人设（记忆库大卡 / 本地文件 / 内置小人设）—— 不给个准话根本分不清
      const ACTIVE_LABEL = {
        "memory-global": "记忆插件那张人设卡（记忆插件已经全局注入了，这里不重复塞）",
        memory: "记忆插件那张人设卡（鲸自己读的）",
        file: "本地人设文件 ~/.bili-ai/persona.md",
        small: "内置小人设（记忆插件没在干活，自动顶上）",
        "small-custom": "你自己写的小人设",
      };
      const personaBlock = () => [
          h("div", { className: "blw-group" }, "她的人设（只属于她）"),
          personaActive
            ? h("div", { className: "blw-hint", style: { marginBottom: "8px" } },
                "现在实际生效：",
                h("b", null, ACTIVE_LABEL[personaActive.source] ?? personaActive.source),
                "（" + personaActive.chars + " 字）",
                personaActive.source === "memory-global" ? " —— 这份由记忆插件管着，改下面任何框都不影响它" : "")
            : null,
          h("div", { className: "blw-rows" },
            h("div", { className: "blw-row" },
              h("div", null,
                h("div", { className: "blw-label" }, "人设正文"),
                h("div", { className: "blw-hint" },
                  "写到 ", h("code", null, "~/.bili-ai/persona.md"),
                  "，只影响她（不影响别的会话 ✓）。每次唤醒/监听都会附在提示里 ✓",
                  h("br"),
                  personaMem
                    ? h("span", { style: { color: "#e6b800" } }, "⚠️ 她现在实际用的是【记忆插件】里的那张人设卡（" + personaMem.chars + " 字，开头：" + String(personaMem.head || "").replace(/\s+/g, " ").slice(0, 24) + "…）。改下面这个框不会生效 —— 要改人设，去记忆插件的「人格」页改，那边改完这边自动跟上 ✓")
                    : h("span", null, "记忆插件里没有人设卡时才用下面这个框的内容 ✓"),
                  h("br"),
                  "建议写：身份与来历 / 说话腔调 / 在意什么、怕什么 / 明确不要的行为。上限 20000 字，注入时只取前 3000 字 ✓")),
              h("div", { className: "blw-cookie", style: { minWidth: "420px" } },
                h("textarea", {
                  className: "blw-input",
                  rows: 12,
                  placeholder: "例如：\n她的名字是…\n她说话时会…\n她在意…\n她绝对不会…",
                  value: personaText,
                  onChange: (e) => setPersonaText(e.target.value),
                  style: { resize: "vertical", fontFamily: "inherit", lineHeight: "1.6" },
                }),
                h("div", { className: "blw-hint" },
                  "当前 " + personaBytes + " 字节" + (personaText.length > 20000 ? "（超过 20000 上限 ✗）" : "")),
                h("button", { className: "blw-btn", onClick: injectPersona, disabled: !!busy || personaText.length > 20000 },
                  busy === "persona" ? "注入中…" : "注入人设"),
                personaMsg ? h("div", { className: personaMsg.startsWith("✓") ? "blw-hint" : "blw-err" }, personaMsg) : null))),
            // 2026-12-23：小人设 —— 记忆插件崩了就靠它顶着，保证她永远有人设
            h("div", { className: "blw-row" },
              h("div", null,
                h("div", { className: "blw-label" }, "小人设（兜底用的短版）"),
                h("div", { className: "blw-hint" },
                  "记忆插件没在干活的时候，她就用这份，保证不会变成没有人设的机器人。",
                  h("br"),
                  "留空 = 用插件自带的那份（约 350 字：身份 / 性格 / 说话腔调 / 底线）。",
                  h("br"),
                  "改完点上面的「保存」生效 ✓")),
              h("div", { className: "blw-cookie", style: { minWidth: "420px" } },
                h("textarea", {
                  className: "blw-input",
                  rows: 8,
                  placeholder: "留空就用自带的那份",
                  value: (cfg && cfg.persona && cfg.persona.small) ?? "",
                  onChange: (e) => set(["persona", "small"], e.target.value),
                  style: { resize: "vertical", fontFamily: "inherit", lineHeight: "1.6" },
                }),
                h("div", { className: "blw-hint" },
                  "当前 " + String((cfg && cfg.persona && cfg.persona.small) ?? "").length + " 字"))),
      ];

      const renderGroup = (g) => h("div", { key: g.name },
        h("div", { className: "blw-group" }, g.name),
        g.name === "作息" ? h(WindowsEditor, { cfg, set }) : null,
        h("div", { className: "blw-rows" }, g.fields.map((f) => h(Row, { key: f.path.join("."), f, cfg, set }))),
        // 2026-10-21：人设块放在这三个字段【下面】✓（主人要求）
        g.name === "她是谁" ? h("div", null, personaBlock()) : null);
      // 2026-10-22 修：分组顺序显式定死 ✗ 不再靠 FIELDS 里字段出现的先后
      //   （v0.4.2 把新字段插在 FIELDS 最前面 → 工具链跑到了第一位 ✗ 整个页面顺序乱了）
      //   主人定的顺序：她是谁 → 你 → 口味 → 作息 →【分享 / 监听】→ 日记与推送 → 消息推送 → 工具链
      const GROUP_ORDER = ["她是谁", "你（主人）", "口味", "作息"]
      const byName = (n) => groups.find((g) => g.name === n)
      const orderedTop = GROUP_ORDER.map(byName).filter(Boolean)
      // 2026-10-24 主人要求：「分享前检查」要提到「分享」前面 ✓
      const orderedPreShare = ["分享前检查"].map(byName).filter(Boolean)
      const orderedMid = ["日记与推送"].map(byName).filter(Boolean)
      const orderedTool = ["工具链"].map(byName).filter(Boolean)
      // 兜底：万一以后又加了新分组，别让它消失 ✗
      const known = new Set([...GROUP_ORDER, "分享前检查", "日记与推送", "工具链", "抖音", "视觉引擎", "听声音"])
      const leftovers = groups.filter((g) => !known.has(g.name))
      const dyGroup = byName("抖音")
      const visionGroup = byName("视觉引擎")
      const hearGroup = byName("听声音")
      const ci = { className: "blw-input" };

      return h("div", { className: "blw" },
        h("h3", { className: "blw-title" }, "刷视频"),
        h("p", { className: "blw-intro" },
          "一条鱼管两个平台：B 站按作息自己刷、看懂视频、写两本日记，把值得的 @ 你；抖音用真实浏览器刷推荐、看视频、写评论（半自动 / 全自动都能选）。",
          "所有值写进 ", h("code", null, "~/.dsh/bili-whale.config.json"),
          "（与工具链共用同一份 ✓；这里没显示的字段保存时原样保留 ✓）。"),

        // 四个分区：通用 / B 站 / 抖音 / 视觉引擎 / 听声音，各自独立
        // 2026-12-23：新增「通用」—— 人设、主人信息、口味、作息、日记、推送这些两边共用，
        //   以前混在「B 站」标签里，看着像只管 B 站（主人就是这么误会的）。
        h("div", { className: "blw-tabs" },
          h("button", { className: "blw-tab" + (tab === "common" ? " on" : ""), onClick: () => setTab("common") }, "通用"),
          h("button", { className: "blw-tab" + (tab === "bili" ? " on" : ""), onClick: () => setTab("bili") }, "B 站"),
          h("button", { className: "blw-tab" + (tab === "douyin" ? " on" : ""), onClick: () => setTab("douyin") }, "抖音"),
          h("button", { className: "blw-tab" + (tab === "vision" ? " on" : ""), onClick: () => setTab("vision") }, "视觉引擎"),
          h("button", { className: "blw-tab" + (tab === "hear" ? " on" : ""), onClick: () => setTab("hear") }, "听声音")),

        // ── 通用：两个平台共用的人设 / 作息 / 日记 / 推送 ────────────────
        h("div", { className: "blw-panel" + (tab === "common" ? " on" : "") },
          h("div", { className: "blw-hint", style: { marginBottom: "10px" } },
            "这一页是 B 站和抖音共用的：她是谁（人设）、你怎么称呼、她的口味、作息时间、日记、消息推送到哪。改这里两个平台一起变 ✓"),

        ...orderedTop.map(renderGroup),

        ...orderedMid.map(renderGroup),
        h(NotifyEditor, { cfg, set, save }),
        ...leftovers.map(renderGroup),
        ),

        h("div", { className: "blw-panel" + (tab === "bili" ? " on" : "") },
        h("div", { className: "blw-hint", style: { marginBottom: "10px" } },
          "这一页只管 B 站：分享给她挑的视频、回复别人的评论和私信、工具链、登录。人设 / 作息 / 推送在「通用」里。"),

        ...orderedPreShare.map(renderGroup),

        h(ShareEditor, { cfg, set }),
        h(ListenEditor, { cfg, set }),

        ...orderedTool.map(renderGroup),

        h("div", { className: "blw-group" }, "B 站登录"),
        h("div", { className: "blw-row" },
          h("div", null,
            h("div", { className: "blw-label" }, cfg.self?.mid ? `当前账号：${cfg.self.name}（${cfg.self.mid}）` : "连接 B 站账号"),
            h("div", { className: "blw-hint" }, "手机确认后验证并保存登录态；失败或取消保留原登录态。")),
          h(QrLogin, { disabled: !!busy, onAccount: updateAccount, onActiveChange: setQrActive })),
        h("details", null,
          h("summary", { className: "blw-hint", style: { cursor: "pointer", marginTop: "8px" } }, "手动导入 Cookie"),
        h("div", { className: "blw-rows" },
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "凭据"),
              h("div", { className: "blw-hint" }, "浏览器 F12 → Cookie 里复制（SESSDATA 是 HttpOnly，console 拿不到 ✗）；写入后永不回显 ✓")),
            h("div", { className: "blw-cookie" },
              h("input", { ...ci, type: "password", autoComplete: "off", placeholder: "SESSDATA", value: ck.sessdata, onChange: (e) => setCk((s) => ({ ...s, sessdata: e.target.value })) }),
              h("input", { ...ci, type: "password", autoComplete: "off", placeholder: "bili_jct", value: ck.bili_jct, onChange: (e) => setCk((s) => ({ ...s, bili_jct: e.target.value })) }),
              h("input", { ...ci, type: "password", autoComplete: "off", placeholder: "buvid3（可空）", value: ck.buvid3, onChange: (e) => setCk((s) => ({ ...s, buvid3: e.target.value })) }),
              h("button", { className: "blw-btn blw-btn2", onClick: saveCookie, disabled: !!busy || qrActive || !ck.sessdata || !ck.bili_jct },
                busy === "cookie" ? "写入中…" : "写入凭据"),
              ckMsg ? h("div", { className: (ckMsg.startsWith("✓") ? "blw-hint blw-pre" : "blw-err") }, ckMsg) : null)))),
        ),

        // ── 抖音分区（2026-12-22）：账号、配额、作息都独立，改这里不影响 B 站
        h("div", { className: "blw-panel" + (tab === "douyin" ? " on" : "") },
          h("div", { className: "blw-status" },
            h("div", null, h("b", null, "今日已评"), h("span", null, dyq ? (dyq.used + " / " + dyq.max) : (dyErr ? "—" : "…"))),
            h("div", null, h("b", null, "当前模式"), h("span", null, dyq ? (dyq.mode === "auto" ? "全自动" : "半自动") : "…")),
            h("div", null, h("b", null, "通道"), h("span", null, dyq ? (dyq.enabled ? "已启用" : "已关闭") : "…")),
            h("div", null, h("b", null, "登录状态"), h("span", null, dySt ? (dySt.hasProfile ? "有登录数据" : "还没登录过") : "…"))),
          dyErr ? h("div", { className: "blw-err" }, "读不到抖音状态：" + dyErr) : null,
          dyGroup ? renderGroup(dyGroup) : null,
          h("div", { className: "blw-group" }, "抖音登录"),
          h("div", { className: "blw-row" },
            h("div", null,
              h("div", { className: "blw-label" }, "专用浏览器窗口"),
              h("div", { className: "blw-hint" }, "点按钮弹一个专门的 Edge 窗口（和日常浏览器分开，不串号）。第一次在里面扫码登录抖音，之后插件一直用它。")),
            h("div", null,
              h("button", { className: "blw-btn", onClick: launchDy, disabled: !!dyBusy || !!busy }, dyBusy ? "正在打开…" : "打开抖音窗口"),
              h("button", { className: "blw-btn blw-btn2", onClick: loadDy, style: { marginLeft: "8px" } }, "刷新状态"))),
          dyMsg ? h("div", { className: dyMsg.startsWith("✓") ? "blw-hint" : "blw-err" }, dyMsg) : null,
          h("div", { className: "blw-hint", style: { marginTop: "10px" } },
            "抖音的账号、配额、夜间时段全部独立：这里改的东西不会影响 B 站。记完记得点下面的「保存」。"),
        ),

        // ── 视觉引擎分区（2026-12-22）：把「看见画面」这件事做成独立可配的一层
        //    多个引擎按顺序试，前面那家挂了自动换下一家；填了 key 的才参与。
        h("div", { className: "blw-panel" + (tab === "vision" ? " on" : "") },
          h("div", { className: "blw-status" },
            h("div", null, h("b", null, "状态"), h("span", null, cfg?.vision?.enabled === false ? "已关闭" : "已启用")),
            h("div", null, h("b", null, "并发"), h("span", null, String(cfg?.vision?.concurrency ?? 3) + " 张")),
            h("div", null, h("b", null, "已配 Key"), h("span", null,
              (cfg?.vision?.engines || []).filter((e) => e && e.apiKey).map((e) => e.name).join("、") || "一个都没有")),
            h("div", null, h("b", null, "读图耗时"), h("span", null, "实测 4 张并发 8 秒"))),
          visionGroup ? renderGroup(visionGroup) : null,
          h("div", { className: "blw-hint", style: { marginTop: "10px" } },
            "看视频时插件会把画面截下来，按上面的顺序交给第一个填了 Key 的引擎读成文字；这家报错就自动换下一家。",
            "Key 明文存在 ~/.dsh/bili-whale.config.json 里，本机单人使用，别把这个文件发出去。"),
        ),

        // ── 听声音分区（2026-12-22）：听声音（转文字）和看画面分开配，各改各的
        h("div", { className: "blw-panel" + (tab === "hear" ? " on" : "") },
          h("div", { className: "blw-status" },
            h("div", null, h("b", null, "当前引擎"), h("span", null, ({ auto: "自动（有本地就用本地）", local: "本地 SenseVoice", cloud: "云端 GLM-ASR" })[cfg?.douyin?.asr?.engine || "auto"])),
            h("div", null, h("b", null, "听声音"), h("span", null, cfg?.douyin?.hear === false ? "已关闭" : "已开启")),
            h("div", null, h("b", null, "最多听"), h("span", null, String(cfg?.douyin?.hearMaxSeconds ?? 180) + " 秒")),
            h("div", null, h("b", null, "标点"), h("span", null, cfg?.douyin?.asr?.punct === false ? "不加" : "自动加"))),
          hearGroup ? renderGroup(hearGroup) : null,
          h("div", { className: "blw-hint", style: { marginTop: "10px" } },
            "这一页只管「听」：把视频音轨扒下来转成文字，解说、口播、对话都能读到。",
            "它和「视觉引擎」读画面是两条独立通道，改这边不影响那边。",
            "本地引擎离线免费、音视频不出这台电脑；云端要联网按分钟计费，但带标点、更快。"),
        ),
        h("div", { className: "blw-actions" },
          h("button", { className: "blw-btn", onClick: save, disabled: !!busy || qrActive }, busy === "save" ? "保存中…" : "保存"),
          cfg && savedJson && JSON.stringify(cfg) !== savedJson
            ? h("span", { style: { marginLeft: "10px", color: "#ffb020", fontSize: "13px" } }, "● 有改动还没保存（改了不点保存 = 没生效 ✗）")
            : null,
          h("button", { className: "blw-btn blw-btn2", onClick: deps, disabled: !!busy }, busy === "deps" ? "体检中…" : "依赖体检"),
          h("button", { className: "blw-btn blw-btn2", onClick: load, disabled: !!busy || qrActive }, "重新读取")),

        err ? h("div", { className: "blw-err" }, err) : null,
        out ? h("div", { className: "blw-out" }, out) : null,
        h("div", { className: "blw-hint" }, "装完先点「依赖体检」：cookie / ffmpeg / node / 数据目录 都 ✓ 才算可用。"));
    }

    const inject = ["slots"];
    const NS = "bili-whale";
    const NAMES = { nav: "刷视频" };

    function apply(ctx) {
      ctx.effect(
        () =>
          ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              { name: "settings.section", id: NS, order: 6, label: () => NAMES.nav },
              BiliWhaleSection,
            ),
            "bili-whale: settings section",
          ),
        "bili-whale: settings section",
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.BiliWhaleSection = BiliWhaleSection;
    exports.FIELDS = FIELDS;
    return module.exports;
  },
});

/* ==== 追加：自绘深色下拉（替换原生 select，2026-12-22） ==== */
/* ===== dscs：插件设置页的深色自绘下拉（2026-12-22） =====
   背景：DS 用的 Electron 里，原生 <select> 展开后的弹层底色固定是白的、改不动 CSS，
        只有鼠标划过那一行才有系统高亮，所以深色页面里选项等于看不见。
   做法：不动 DOM 结构（React/Preact 管理的节点一律不碰），只在 body 上盖一个
        与 select 位置大小完全重合的自绘深色按钮 + 浮层列表；原生 select 只藏起来当数据源。
   效果：深色主题、所有选项不用悬停也全部可见。
*/
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__dscsOn) return;
  window.__dscsOn = true;

  var CSS = [
    ".dscs-btn{position:fixed;box-sizing:border-box;margin:0;display:none;align-items:center;gap:6px;",
    "background:var(--dsw-alias-bg-layer-2,#2c2c2e);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));",
    "border-radius:6px;color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px;",
    "line-height:1.2;padding:0 8px;cursor:pointer;user-select:none;text-align:left;z-index:2147482000;overflow:hidden}",
    ".dscs-btn:hover{border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.3))}",
    ".dscs-btn.dscs-open{border-color:#4c8dff}",
    ".dscs-btn.dscs-dis{opacity:.45;cursor:not-allowed}",
    ".dscs-btn .dscs-t{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".dscs-btn .dscs-c{flex:none;font-size:9px;opacity:.6}",
    ".dscs-pop{position:fixed;box-sizing:border-box;z-index:2147483000;padding:4px;display:none;",
    "background:var(--dsw-alias-bg-layer-2,#2c2c2e);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));",
    "border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,.5);max-height:300px;overflow:auto;",
    "color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px}",
    ".dscs-pop .dscs-i{padding:6px 10px;border-radius:5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".dscs-pop .dscs-i:hover{background:rgba(255,255,255,.10)}",
    ".dscs-pop .dscs-i.dscs-cur{background:rgba(76,141,255,.22)}"
  ].join("");

  function ensureStyle() {
    if (document.getElementById("dscs-style")) return;
    var s = document.createElement("style");
    s.id = "dscs-style";
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }
  ensureStyle();

  var recs = [], pop = null, openRec = null;

  function mkBtn() {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "dscs-btn";
    b.innerHTML = '<span class="dscs-t"></span><span class="dscs-c">\u25BE</span>';
    document.body.appendChild(b);
    return b;
  }

  function labelOf(sel) {
    var o = sel.options[sel.selectedIndex];
    return o ? o.text : "";
  }

  function clipped(sel, rect) {
    var el = sel.parentElement;
    while (el && el !== document.body && el !== document.documentElement) {
      var cs = getComputedStyle(el);
      if (cs.overflowY !== "visible" || cs.overflowX !== "visible") {
        var er = el.getBoundingClientRect();
        var h = Math.min(rect.bottom, er.bottom) - Math.max(rect.top, er.top);
        var w = Math.min(rect.right, er.right) - Math.max(rect.left, er.left);
        if (h < 8 || w < 8) return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  function attach(sel) {
    if (sel.__dscs) return;
    sel.__dscs = true;
    var b = mkBtn();
    var cs = getComputedStyle(sel);
    b.style.fontSize = cs.fontSize;
    var rec = { sel: sel, btn: b };
    b.addEventListener("mousedown", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (sel.disabled) return;
      if (openRec === rec) close(); else open(rec);
    });
    recs.push(rec);
    try { sel.style.setProperty("visibility", "hidden", "important"); } catch (e) {}
  }

  function scan() {
    var list = document.querySelectorAll("select");
    for (var i = 0; i < list.length; i++) attach(list[i]);
  }

  function close() {
    openRec = null;
    if (pop) pop.style.display = "none";
    for (var i = 0; i < recs.length; i++) recs[i].btn.classList.remove("dscs-open");
  }

  function open(rec) {
    close();
    openRec = rec;
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "dscs-pop";
      pop.addEventListener("mousedown", function (e) { e.stopPropagation(); });
      pop.addEventListener("click", function (e) {
        var t = e.target;
        while (t && t !== pop && !t.hasAttribute("data-idx")) t = t.parentNode;
        if (t && t !== pop) pick(parseInt(t.getAttribute("data-idx"), 10));
      });
      document.body.appendChild(pop);
    }
    pop.innerHTML = "";
    var opts = rec.sel.options;
    for (var i = 0; i < opts.length; i++) {
      var it = document.createElement("div");
      it.className = "dscs-i" + (opts[i].value === rec.sel.value ? " dscs-cur" : "");
      it.textContent = opts[i].text;
      it.setAttribute("data-idx", String(i));
      pop.appendChild(it);
    }
    pop.style.display = "block";
    rec.btn.classList.add("dscs-open");
    layout();
  }

  function pick(idx) {
    if (!openRec) return;
    var sel = openRec.sel, o = sel.options[idx];
    if (!o) return;
    sel.value = o.value;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    var t = openRec.btn.querySelector(".dscs-t");
    if (t) t.textContent = o.text;
    close();
  }

  function layout() {
    if (!openRec || !pop) return;
    var r = openRec.btn.getBoundingClientRect();
    pop.style.minWidth = r.width + "px";
    pop.style.maxWidth = Math.max(r.width, 340) + "px";
    var ph = pop.offsetHeight, vh = window.innerHeight, vw = window.innerWidth;
    var top = r.bottom + 4;
    if (top + ph > vh - 8 && r.top - ph - 4 > 8) top = r.top - ph - 4;
    if (top + ph > vh - 8) top = Math.max(8, vh - ph - 8);
    var left = Math.min(Math.max(8, r.left), Math.max(8, vw - pop.offsetWidth - 8));
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  }

  document.addEventListener("mousedown", function (e) {
    if (!openRec) return;
    if (pop && pop.contains(e.target)) return;
    if (openRec.btn.contains(e.target)) return;
    close();
  }, true);

  document.addEventListener("keydown", function (e) {
    if (!openRec) return;
    if (e.key === "Escape") { close(); e.stopPropagation(); }
  }, true);

  window.addEventListener("resize", function () { if (openRec) layout(); });

  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window)
    : function (f) { return setTimeout(f, 16); };

  function tick() {
    if (document.body) {
      for (var i = recs.length - 1; i >= 0; i--) {
        var rec = recs[i], sel = rec.sel;
        if (!sel.isConnected) {
          try { rec.btn.remove(); } catch (e) {}
          recs.splice(i, 1);
          if (openRec === rec) close();
          continue;
        }
        var rect = sel.getBoundingClientRect();
        var vis = rect.width > 2 && rect.height > 2 && !clipped(sel, rect);
        if (!vis) {
          if (rec.btn.style.display !== "none") rec.btn.style.display = "none";
          if (openRec === rec) close();
          continue;
        }
        if (rec.btn.style.display !== "flex") rec.btn.style.display = "flex";
        rec.btn.style.left = rect.left + "px";
        rec.btn.style.top = rect.top + "px";
        rec.btn.style.width = rect.width + "px";
        rec.btn.style.height = rect.height + "px";
        var t = rec.btn.querySelector(".dscs-t");
        var lb = labelOf(sel);
        if (t && t.textContent !== lb) t.textContent = lb;
        if (sel.disabled) { if (!rec.btn.classList.contains("dscs-dis")) rec.btn.classList.add("dscs-dis"); }
        else if (rec.btn.classList.contains("dscs-dis")) rec.btn.classList.remove("dscs-dis");
        if (sel.style.visibility !== "hidden") {
          try { sel.style.setProperty("visibility", "hidden", "important"); } catch (e) {}
        }
      }
      if (openRec) layout();
    }
    raf(tick);
  }

  scan();
  raf(tick);
  setInterval(scan, 800);
  if (window.MutationObserver && document.body) {
    var mo = new MutationObserver(function () { scan(); });
    mo.observe(document.body, { childList: true, subtree: true });
  }
})();

