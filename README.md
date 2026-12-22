# dsh-whale-cj · 养鱼双平台版

一条鱼，同时刷 **B 站** 和 **抖音**。

## 安装

```powershell
# 1) 装包（npm 上已有，也可以 git clone 这个仓库）
npm i dsh-whale-cj

# 2) 让 DS 加载：profile 的 package.json 里加两处
#    dependencies:         "dsh-whale-cj": "^0.1.0"
#    dsh.profile.bundles:  追加 "dsh-whale-cj"

# 3) 重启 DS，设置页出现「设置 → 刷视频」
```

- npm：<https://www.npmjs.com/package/dsh-whale-cj>
- GitHub：<https://github.com/changjiang91/dsh-whale-cj>
- 依赖只有一个：`qrcode`（扫码登录用）。

## 这是怎么来的

| 部分 | 来源 | 说明 |
|---|---|---|
| B 站通道（全部功能 + 设置页） | `dsh-bili-whale` v0.4.6，MIT 许可，原作者 **changjiang91**（github.com/changjiang91/dsh-plugins） | **整包并入**，不是引用、不是依赖。原作者的 `LICENSE` 与 `NOTICE.md` 原样保留 |
| 抖音通道（5 个工具） | 自己写的 | 真实 Edge + CDP 操作页面，不碰抖音接口签名 |

保留 MIT 声明是许可证的硬要求。原作者项目仍在更新，本包是 2026-12-22 的快照，**上游以后的修 bug、加功能都不会自动到这里**（原 README 存档见 `UPSTREAM-README.md`）。

## 装了什么

### B 站侧（原养鱼，代码一行没删）

- 设置页：DS「设置 → 养鱼」，27 项配置（`/dsh-bili/`）
- 12 条 API 路由：配置读写、扫码登录、cookie 写入、人设、依赖体检、待审队列、通知测试、状态
- 自主生物钟：每 60 秒 tick 一次，到点自己醒
- 命令行工具链 `tools/bili.mjs` + `tools/commands/*`：刷推荐流、看视频、抓字幕、发评论、发弹幕、私信、发动态、收藏、点赞、搜索、配额、日记、复盘、风控
- 配置：`~/.dsh/bili-whale.config.json`（**和原来同一份，设置不用重填**）
- 凭据：`~/.bili-ai/credentials.json`

### 抖音侧（新写的）

| 工具 | 干什么 |
|---|---|
| `douyin_status` | 浏览器在不在跑、登录没有、今天还剩几条评论额度 |
| `douyin_feed` | 刷抖音精选，返回标题、作者、时长、播放量、链接 |
| `douyin_watch` | 打开单条视频，读标题、作者、点赞评论数、热评、能不能评 |
| `douyin_comment_draft` | **半自动**：评论填进输入框，停在粉色发送键前，你自己点 |
| `douyin_comment_auto` | **全自动低配额**：配额允许时自己点发送 |

抖音用**独立**的一份浏览器，不碰日常用的 Edge：

- 配置目录：`~/.dsh/douyin-chrome`
- 调试端口：`9366`（投稿插件 9355，B 站 9224，互不抢）
- 登录：在那个窗口里手动扫码一次，之后长期有效

配额闸门（`lib/douyin/store.js`）：

- 每天最多 5 条（环境变量 `WHALE_FEED_DAILY_MAX` 可改）
- 两条之间至少隔 10 分钟（`WHALE_FEED_GAP_MIN` 可改）
- 同一条视频永久只评一次
- 凌晨 1:00–6:00 不发
- 账本 `~/.dsh/whale-feed-quota.json`，日志 `~/.dsh/whale-feed-log.jsonl`

## 目录结构

```
dsh-whale-cj/
├── lib/
│   ├── index.js          ← 养鱼主文件 + 末尾挂抖音通道
│   ├── client.js         ← 设置页（养鱼原版，未改）
│   ├── auth.js / credentials.js / scheduler.js / ...
│   └── douyin/           ← 抖音通道（新）
│       ├── tools.js      ← 5 个工具注册
│       ├── page.js       ← 页面操作
│       ├── cdp.js        ← 浏览器连接
│       └── store.js      ← 配额闸门
├── tools/                ← 养鱼命令行工具链（原样）
├── node_modules/qrcode/  ← 指向 profile 里的 qrcode
├── LICENSE               ← 养鱼原 MIT
├── NOTICE.md             ← 养鱼原第三方声明
├── UPSTREAM-README.md    ← 养鱼原说明（存档）
└── cordis.patch.yml
```

## 已知限制（不粉饰）

1. **养鱼上游更新拿不到**：这是整包复制的代价。要跟上游只能重新复制一次，再手工把抖音那段接回去。
2. **抖音全自动从没真发过**：半自动链路实测通过（填字、找到粉色箭头、清空），全自动只验证到"能找到按钮"，没在真实账号上点过发送。
3. **503 的修法有前提**：`lib/index.js` 的 `rejected()` 做了三级降级（新版 `admit` → 旧版 `requestRejection` → 仅回环放行）。第三级只在本机单用户场景成立，跨站请求已单独拦截。
4. **设置页路径仍是 `/dsh-bili/`**：客户端代码里写死了，改路径要同步改 `lib/client.js`，没动。

## 出问题怎么退回去

把这份备份覆盖回去，重启 DS：

```
C:\dswork\dsh\profiles\desktop\package.json.bak-20261222-whalecj
```

旧插件 `dsh-bili-whale` 的目录还在 `node_modules` 里（未删），旧抖音插件 `dsh-whale-feed-cj` 也在 `local-packages` 里，随时可回。
