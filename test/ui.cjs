'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { _electron } = require('playwright')

const output = path.resolve(__dirname, '../.work')
const profile = {
  id: 'mock',
  auto: true,
  host: 'test.example',
  prefix: 'fixture-prefix',
  startService: true,
  user: '',
  port: 4096,
  workspace: {
    projects: ['/work/demo-link'],
    directory: '/work/demo-link',
    sessionID: 'ses_demo',
  },
}

async function run() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-ui-'))
  let app,
    page,
    hits = 0
  const decoy = http.createServer((_req, res) => {
    hits++
    res.end('unexpected')
  })
  try {
    fs.mkdirSync(output, { recursive: true })
    fs.writeFileSync(
      path.join(data, 'profiles.json'),
      JSON.stringify({ profiles: [profile], theme: 'light' }),
    )
    decoy.listen(0, '127.0.0.1')
    await once(decoy, 'listening')
    const env = { ...process.env, CHAMBER_TEST_DATA: data }
    delete env.ELECTRON_RUN_AS_NODE
    app = await _electron.launch({
      args: [path.join(__dirname, 'fake-main.cjs')],
      env,
      timeout: 20000,
    })
    page = await app.firstWindow({ timeout: 15000 })
    page.setDefaultTimeout(9000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const exact = { exact: true }
    const button = (name) => page.getByRole('button', { name, exact: true })
    const visible = (text) => page.getByText(text, exact).first().waitFor()
    const input = page.getByLabel('消息', exact)
    async function send(text) {
      await input.fill(text)
      await input.press('Enter')
    }
    await visible('已有回复')
    await input.waitFor()
    await page.screenshot({ path: path.join(output, 'workspace.png') })
    await page.waitForFunction(
      () =>
        document.querySelector('select[aria-label="Agent"]')?.value === 'build' &&
        document.querySelector('select[aria-label="模型"]')?.value === 'demo/code',
    )
    console.log('✓ Restored workspace and selected named Agent and model defaults')
    // Only use local fixtures. A second, untrusted loopback origin must never
    // receive a request, even with CORS checks disabled for this fetch.
    const denied = await page.evaluate(async (port) => {
      try {
        await fetch('http://127.0.0.1:' + port + '/untrusted', {
          mode: 'no-cors',
        })
        return false
      } catch {
        return true
      }
    }, decoy.address().port)
    assert.ok(denied)
    assert.equal(hits, 0)
    assert.equal((await fetch(new URL('/api/path', page.url()))).status, 403)
    const blocked = await page.evaluate(async () =>
      Promise.all(
        ['/api/global/upgrade', '/api/session/ses_demo/share', '/api/mcp'].map(
          async (u) => (await fetch(u, { method: 'POST' })).status,
        ),
      ),
    )
    assert.deepEqual(blocked, [403, 403, 403])
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
    console.log('✓ Blocked other origins, unauthenticated access and disallowed actions')
    await send('测试流式消息')
    await visible('收到：测试流式消息')
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log('✓ Streamed a response')
    await send('请求审批')
    await button('允许一次').click()
    await visible('收到：once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('请求审批')
    const alwaysReply = page.waitForRequest(
      (r) => r.url().includes('/permission/') && r.method() === 'POST',
    )
    await button('始终允许').click()
    assert.equal((await alwaysReply).postDataJSON().reply, 'always')
    await visible('收到：always')
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('长权限请求')
    await button('允许一次').waitFor()
    const cardLayout = await page.locator('.approval').evaluate((card) => {
      const content = card.querySelector('.approval-content')
      const actions = card.querySelector('.approval-actions')
      const c = card.getBoundingClientRect(),
        a = actions.getBoundingClientRect()
      return {
        overflow: content.scrollHeight > content.clientHeight,
        visible: a.bottom <= c.bottom + 1 && a.top >= c.top && a.bottom <= window.innerHeight,
      }
    })
    assert.deepEqual(cardLayout, { overflow: true, visible: true })
    await page.screenshot({ path: path.join(output, 'approval-card.png') })
    await button('允许一次').click()
    await visible('收到：once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('快速批准').click()
    await page.getByLabel('启用快速批准', exact).check()
    await page.getByLabel('自动批准的外部目录', exact).fill('/work/shared')
    await page.getByLabel('自动批准常用查询命令', exact).check()
    await button('保存规则').click()
    await send('请求外部目录')
    await visible('收到：once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('查询命令')
    await visible('收到：once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('未匹配命令')
    await button('允许一次').waitFor()
    await button('拒绝').click()
    await visible('收到：reject')
    await button('停止生成').waitFor({ state: 'hidden' })
    assert.equal(
      (await page.evaluate(async () => (await window.desktop.read()).profiles[0].quickApproval))
        .enabled,
      true,
    )
    await send('未匹配命令')
    await button('添加快速规则').click()
    assert.equal(await page.getByLabel('自动批准的完整命令', exact).inputValue(), 'npm run example')
    await button('保存规则').click()
    await visible('收到：once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('快速批准 · 开').click()
    await page.getByLabel('启用快速批准', exact).uncheck()
    await button('保存规则').click()
    await send('查询命令')
    await button('拒绝').click()
    await visible('收到：reject')
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log(
      '✓ Kept approval actions visible, applied scoped rules, seeded exact rules and disabled automatic replies',
    )
    await send('请提问')
    await page.getByRole('radio').first().check()
    await button('提交回答').click()
    await visible('收到：中文')
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log('✓ Replied to an approval and an interactive question')
    await send('长任务')
    await button('停止生成').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log('✓ Stopped a running session')
    await button('文件').click()
    await button('README.md').click()
    await button('引用文件').click()
    await button('关闭面板').click()
    await page.getByLabel('模型', exact).selectOption('demo/code')
    await page.getByLabel('推理强度', exact).selectOption('high')
    const sent = page.waitForRequest(
      (r) => r.url().includes('/prompt_async') && r.method() === 'POST',
    )
    await send('检查引用')
    const payload = (await sent).postDataJSON()
    assert.deepEqual(payload.model, { providerID: 'demo', modelID: 'code' })
    assert.equal(payload.variant, 'high')
    assert.equal(payload.parts.find((p) => p.type === 'file')?.url, 'file:///work/demo/README.md')
    await visible('收到：检查引用')
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log('✓ Attached a project file and selected the configured model and variant')
    await button('会话操作').click()
    await button('重命名').click()
    await page.getByLabel('会话名称', exact).fill('更名测试')
    await button('保存').click()
    await button('更名测试').waitFor()
    await button('添加项目').click()
    await page.getByLabel('项目路径', exact).fill('/work/demo-link')
    await button('打开此目录').click()
    await page.getByRole('dialog', { name: '添加项目' }).waitFor({ state: 'hidden' })
    await button('更名测试').click()
    await visible('已有回复')
    assert.equal(await page.getByText('服务器返回了不同的目录，请检查项目路径', exact).count(), 0)
    await page.waitForFunction(async () => {
      const p = (await window.desktop.read()).profiles[0]
      return (
        p.workspace.directory === '/work/demo' && !p.workspace.projects.includes('/work/demo-link')
      )
    })
    await button('更名测试').click()
    await button('添加项目').click()
    await page.getByLabel('项目路径', exact).fill('/work/other')
    await button('打开此目录').click()
    await button('other').waitFor()
    await visible('暂无会话')
    assert.equal(await button('更名测试').count(), 0)
    await send('第二个项目')
    await visible('收到：第二个项目')
    await button('demo').click()
    await button('更名测试').click()
    await visible('已有回复')
    assert.equal(await page.getByText('收到：第二个项目', exact).count(), 0)
    assert.deepEqual(errors, [])
    console.log('✓ Renamed a session, added a project, created a session and switched back')
    await input.fill('断线时的草稿')
    await app.evaluate(({ app }) => app.testDrop())
    await page.getByText('连接中断，正在重新连接…').first().waitFor()
    await page.waitForFunction(async () => (await window.desktop.read()).state.phase === 'online')
    assert.equal(await input.inputValue(), '断线时的草稿')
    await input.fill('')
    await visible('已有回复')
    await page.getByText('连接中断，正在重新连接…').first().waitFor({ state: 'hidden' })
    await page.getByText('同步中', exact).waitFor({ state: 'hidden' })
    await send('再次连接')
    await visible('收到：再次连接')
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log('✓ Reconnected without losing or submitting the draft')
    await button('会话操作').click()
    await button('分叉会话').click()
    await button('分支会话').waitFor()
    await button('会话操作').click()
    await button('归档会话').click()
    await button('分支会话').waitFor({ state: 'hidden' })
    await button('已归档').click()
    await button('分支会话').click()
    await button('会话操作').click()
    await button('恢复会话').click()
    await button('分支会话').waitFor()
    console.log('✓ Forked, archived and restored a session')
    await button('分支会话').click()
    await send('/review 变更')
    await visible('收到：/review 变更')
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('任务 A')
    await visible('收到：任务 A')
    await send('队列 B')
    await visible('收到：队列 B')
    await button('停止生成').waitFor({ state: 'hidden' })
    assert.equal(await page.getByText('收到：队列 B', exact).count(), 1)
    await send('![外部图片](http://127.0.0.1:' + decoy.address().port + '/image)')
    await button('停止生成').waitFor({ state: 'hidden' })
    assert.equal(hits, 0)
    assert.equal(await page.locator('.markdown img').count(), 0)
    console.log(
      '✓ Sent a configured slash command and queued prompt, blocked remote Markdown images',
    )
    await button('终端').click()
    const connection = page.waitForEvent('websocket')
    await button('新建终端').click()
    const ws = await connection
    assert.ok(ws.url().includes('/api/pty/'))
    await page.waitForFunction(() =>
      document.querySelector('.xterm-rows')?.textContent.includes('Fixture terminal'),
    )
    await button('结束终端').click()
    await button('结束').click()
    await button('关闭面板').click()
    console.log('✓ Opened and closed the fixture terminal through the authenticated WebSocket')
    await button('断开连接').click()
    await button('高级设置').click()
    assert.equal(await page.getByLabel('启动前缀', exact).inputValue(), 'fixture-prefix')
    assert.equal(await page.getByLabel('启动前缀', exact).evaluate((el) => el.type), 'text')
    assert.equal(await page.getByLabel('服务未运行时自动启动').isChecked(), true)
    for (const label of ['服务用户名', '服务密码', 'SSH 端口'])
      assert.equal(await page.getByLabel(label, exact).count(), 0)
    await button('新建连接').click()
    await button('高级设置').click()
    assert.equal(await page.getByLabel('服务未运行时自动启动').isChecked(), true)
    assert.equal(await page.getByLabel('启动应用时自动连接').isChecked(), true)
    await page.screenshot({
      path: path.join(output, 'connection.png'),
      scale: 'css',
    })
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error(error)
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(output, 'ui-failure.png') }).catch(() => {})
      console.error(
        (
          await page
            .locator('body')
            .innerText({ timeout: 1500 })
            .catch(() => '')
        ).slice(0, 1000),
      )
    }
    throw error
  } finally {
    decoy.close()
    if (page && !page.isClosed())
      await page.evaluate(() => document.querySelector('textarea')?.blur()).catch(() => {})
    if (app) {
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
        .catch(() => {})
      await app.close().catch(() => {})
    }
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 })
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
