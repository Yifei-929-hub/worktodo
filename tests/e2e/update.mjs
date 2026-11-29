// 在真实 Electron 窗口中检查更新提醒（U1–U5）。版本查询指向本机的模拟服务。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const dir = mkdtempSync(join(tmpdir(), 'worktodo-e2e-'))
const clockFile = join(dir, 'clock.txt')
const crashFile = join(dir, 'crash.txt')
const shots = process.env.WORKTODO_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
writeFileSync(clockFile, '0')
let offset = 0
const advance = (ms) => writeFileSync(clockFile, String((offset += ms)))

// 模拟 GitHub 的“最新发布”
const requests = []
let mode = 'release'
let release = {}
const makeRelease = (tag, patch = {}) => ({
  tag_name: tag,
  name: `WorkTodo ${tag.slice(1)}`,
  body: `## 新功能\n\n- **重复待办**\n- 修复 \`问题\``,
  html_url: `https://github.com/Yifei-929-hub/worktodo/releases/tag/${tag}`,
  draft: false,
  prerelease: false,
  ...patch
})
const server = createServer((req, res) => {
  requests.push({ url: req.url, method: req.method, headers: req.headers })
  if (mode === 'hang') return
  if (mode === 'error') return res.writeHead(500).end('error')
  if (mode === 'html') return res.writeHead(200).end('<html>not json</html>')
  if (mode === 'big') return res.writeHead(200).end('"' + 'x'.repeat(700 * 1024) + '"')
  if (mode === 'redirect') return res.writeHead(302, { Location: 'http://example.invalid/latest' }).end()
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(release))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const updateUrl = `http://127.0.0.1:${server.address().port}/repos/latest`
const env = {
  ...process.env,
  WORKTODO_USER_DATA: join(dir, 'user-data'),
  WORKTODO_TEST_CLOCK: clockFile,
  WORKTODO_TEST_NOTIFY: '1',
  WORKTODO_TEST_UPDATE_URL: updateUrl
}
delete env.ELECTRON_RUN_AS_NODE

let app
let page
const problems = []
const opened = []
async function eventually(fn, message, tries = 60) {
  let last
  for (let i = 0; i < tries; i++) {
    try {
      return await fn()
    } catch (e) {
      last = e
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error(`${message}: ${last}`)
}
async function launch() {
  app = await _electron.launch({ args: [root], env })
  await app.evaluate((_e, file) => {
    process.on('uncaughtException', (e) => process.getBuiltinModule('node:fs').appendFileSync(file, e.stack + '\n'))
  }, crashFile)
  await app.evaluate(({ shell }) => {
    globalThis.opened = []
    shell.openExternal = async (url) => void globalThis.opened.push(url)
  })
  page = await eventually(() => {
    const p = app.windows().find((w) => w.url().endsWith('#main'))
    assert.ok(p)
    return p
  }, '主窗口未出现')
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && !/example\.invalid|Content Security|ERR_BLOCKED/.test(m.text()) && problems.push(m.text()))
  await page.getByLabel('快速添加').waitFor()
}
const restart = async () => {
  await app.close()
  await launch()
}
const banner = () => page.getByLabel('新版本')
const nav = (name) => page.locator('.nav-item', { hasText: name }).first().click()
const settle = () => page.waitForTimeout(1500)
const shot = (name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : undefined)
const check = async (expected) => {
  await nav('备份与恢复')
  await page.getByRole('button', { name: '立即检查' }).click()
  await page.getByRole('status').getByText(expected).waitFor({ timeout: 15000 })
}

const steps = {
  'U1 启动后发现更高版本，横幅内容正确；请求只带版本号': async () => {
    release = makeRelease('v1.2.0')
    await launch()
    await banner().getByText('WorkTodo 1.2.0 已发布').waitFor()
    assert.equal(await banner().locator('.update-notes').innerText(), '新功能\n\n- 重复待办\n- 修复 问题')
    await shot('update-banner')
    assert.equal(requests.length, 1)
    const h = requests[0].headers
    assert.equal(h['user-agent'], 'WorkTodo/1.1.0')
    assert.equal(h.cookie, undefined)
    assert.equal(requests[0].method, 'GET')
  },
  'P35 一天之内重启不再自动检查，满一天后启动时检查': async () => {
    const n = requests.length
    await restart()
    await settle()
    assert.equal(requests.length, n)
    advance(24 * 3600_000)
    await restart()
    await eventually(() => assert.equal(requests.length, n + 1), '满一天后启动未检查')
    await banner().waitFor()
  },
  'U2 下载只打开发布页；以后再说本次隐藏，重启后再提示': async () => {
    await banner().getByRole('button', { name: '下载' }).click()
    await eventually(async () => {
      assert.deepEqual(await app.evaluate(() => globalThis.opened), ['https://github.com/Yifei-929-hub/worktodo/releases/tag/v1.2.0'])
    }, '未打开发布页')
    await banner().getByRole('button', { name: '以后再说' }).click()
    await banner().waitFor({ state: 'detached' })
    advance(24 * 3600_000)
    await restart()
    await banner().waitFor()
  },
  'U2 忽略这个版本后不再提示，更新的版本发布时再提示': async () => {
    await banner().getByRole('button', { name: '忽略这个版本' }).click()
    await banner().waitFor({ state: 'detached' })
    advance(24 * 3600_000)
    await restart()
    await settle()
    assert.equal(await banner().count(), 0)
    release = makeRelease('v1.3.0')
    advance(24 * 3600_000)
    await restart()
    await banner().getByText('WorkTodo 1.3.0 已发布').waitFor()
    await banner().getByRole('button', { name: '忽略这个版本' }).click()
  },
  'U4 立即检查：发现新版本（含已忽略的）、已是最新、检查失败': async () => {
    await check('发现新版本 1.3.0')
    await banner().waitFor()
    await banner().getByRole('button', { name: '以后再说' }).click()
    release = makeRelease('v1.1.0')
    await check('已是最新版本')
    mode = 'error'
    await check('检查失败，请稍后再试')
    mode = 'release'
    assert.equal(await banner().count(), 0)
  },
  'U1 同版本、更低、无法识别、预发布、非本仓库地址时不提示': async () => {
    for (const r of [
      makeRelease('v1.1.0'),
      makeRelease('v1.0.9'),
      makeRelease('nightly'),
      makeRelease('v9.0.0', { prerelease: true }),
      makeRelease('v9.0.0', { html_url: 'https://evil.example/releases/v9' })
    ]) {
      release = r
      advance(24 * 3600_000)
      await restart()
      await settle()
      assert.equal(await banner().count(), 0, r.tag_name)
    }
  },
  'U3 出错、非 JSON、过大、跳转到其他网站时不提示、不报错': async () => {
    release = makeRelease('v1.2.0')
    for (const m of ['error', 'html', 'big', 'redirect']) {
      mode = m
      advance(24 * 3600_000)
      await restart()
      await settle()
      assert.equal(await banner().count(), 0, m)
      assert.equal(await page.getByRole('alert').count(), 0, m)
    }
    mode = 'release'
  },
  'U4 每天最多自动检查一次；关闭后不再自动联网，立即检查仍可用': async () => {
    release = makeRelease('v1.1.0')
    advance(24 * 3600_000)
    await restart()
    await settle()
    const n = requests.length
    advance(23 * 3600_000)
    await settle()
    assert.equal(requests.length, n)
    advance(3600_000)
    await eventually(() => assert.equal(requests.length, n + 1), '满一天未检查')
    await settle()
    assert.equal(requests.length, n + 1)
    await nav('备份与恢复')
    await page.getByLabel('自动检查更新').uncheck()
    await restart()
    advance(48 * 3600_000)
    await page.waitForTimeout(2500)
    assert.equal(requests.length, n + 1)
    release = makeRelease('v1.2.0')
    await check('发现新版本 1.2.0')
    assert.equal(requests.length, n + 2)
    await page.getByLabel('自动检查更新').check()
  },
  'U5 其他对外请求仍被拦截；界面不能访问查询地址': async () => {
    const mainResult = await app.evaluate(({ net }) =>
      net.fetch('https://example.invalid/').then(() => 'ok', (e) => String(e))
    )
    assert.match(mainResult, /BLOCKED|ERR_/)
    const n = requests.length
    const pageResult = await page.evaluate((u) => fetch(u).then(() => 'ok', () => 'blocked'), updateUrl)
    assert.equal(pageResult, 'blocked')
    assert.equal(requests.length, n)
  },
  'P34 返回不是发布信息时，立即检查显示失败': async () => {
    mode = 'release'
    for (const body of [null, []]) {
      release = body
      await check('检查失败，请稍后再试')
    }
    release = makeRelease('v1.1.0')
  },
  'P33 启动后很快退出、进程拖到检查时间之后，不报错': async () => {
    await app.close()
    app = await _electron.launch({ args: [root], env: { ...env, WORKTODO_TEST_UPDATE_DELAY: '3000' } })
    await app.evaluate((_e, file) => {
      process.on('uncaughtException', (e) => process.getBuiltinModule('node:fs').appendFileSync(file, e.stack + '\n'))
    }, crashFile)
    // 执行退出处理，但让进程继续存在超过检查时间
    await app.evaluate(({ app }) => void app.emit('will-quit', { preventDefault() {} }))
    await new Promise((r) => setTimeout(r, 4500))
    assert.equal(existsSync(crashFile) ? readFileSync(crashFile, 'utf8') : '', '')
    await app.close().catch(() => {})
    await launch()
  },
  'U3 超时时不提示': async () => {
    mode = 'hang'
    await nav('备份与恢复')
    await page.getByRole('button', { name: '立即检查' }).click()
    await page.getByRole('status').getByText('检查失败，请稍后再试').waitFor({ timeout: 20000 })
    mode = 'release'
  },
  '无报错，悬浮窗不显示更新': async () => {
    await nav('悬浮窗')
    const f = await eventually(() => {
      const p = app.windows().find((w) => w.url().endsWith('#float'))
      assert.ok(p)
      return p
    }, '悬浮窗未出现')
    await f.getByLabel('快速添加').waitFor()
    assert.equal(await f.getByText('已发布').count(), 0)
    await app.close()
    assert.equal(existsSync(crashFile) ? readFileSync(crashFile, 'utf8') : '', '')
    assert.deepEqual(problems, [])
  }
}

let failed = 0
try {
  for (const [name, fn] of Object.entries(steps)) {
    try {
      await fn()
      console.log(`通过  ${name}`)
    } catch (e) {
      failed++
      console.log(`失败  ${name}\n${e.stack}`)
      await shot('failure-update')?.catch(() => {})
      break
    }
  }
} finally {
  await app?.close().catch(() => {})
  server.closeAllConnections?.()
  server.close()
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.log(`临时目录未能清理：${e.message}`)
  }
}
process.exit(failed ? 1 : 0)
