// 干跑：不启动浏览器、不连网，只验证合并后的插件能被加载、两边工具都注册成功
const calls = []
const routes = []

const ctx = {
  get: () => null,
  on: () => () => {},
  effect: (fn) => { try { fn() } catch {} },
  sessionController: {},
  connection: null,
  systemPrompt: { section: (x) => calls.push(['prompt', x.name]) },
  webServer: {
    register: ({ kind, path }) => { routes.push(`${kind} ${path}`); return () => {} },
  },
  tools: {
    register: (t) => {
      if (!t.name || typeof t.execute !== 'function' || !t.parameters || !t.output?.schema) {
        throw new Error('工具定义不完整：' + t?.name)
      }
      calls.push(['tool', t.name])
    },
  },
}

const mod = (await import('../../lib/index.js')).default
if (!mod?.name || !mod?.inject) throw new Error('缺少 name / inject')
mod.apply(ctx)

// 生物钟是 setInterval，脚本不会自己退出，这里主动收尾
setTimeout(() => {
  console.log(JSON.stringify({
    plugin: mod.name,
    inject: mod.inject,
    tools: calls.filter((c) => c[0] === 'tool').map((c) => c[1]),
    prompts: calls.filter((c) => c[0] === 'prompt').map((c) => c[1]),
    routes,
  }, null, 2))
  process.exit(0)
}, 1500)
