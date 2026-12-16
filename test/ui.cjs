'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { _electron } = require('playwright')
const { productName } = require('../package.json')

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
      await page.getByRole('dialog', { name: '快速批准' }).waitFor({ state: 'hidden' })
      await input.fill(text)
      await input.press('Enter')
    }
    await visible('已有回复')
    await input.waitFor()
    assert.equal(await page.title(), productName)
    await visible(productName)
    const unexpectedResources = () =>
      page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .map(({ name }) => new URL(name))
          .filter((url) => /^(https?|wss?):$/.test(url.protocol) && url.host !== location.host)
          .map((url) => url.origin),
      )
    assert.deepEqual(await unexpectedResources(), [])
    assert.equal(await button('发送').getAttribute('data-slot'), 'button')
    assert.equal(await button('发送').evaluate((el) => getComputedStyle(el).borderWidth), '1px')
    await page.screenshot({ path: path.join(output, 'workspace.png'), scale: 'css' })
    await page.waitForFunction(
      () =>
        document.querySelector('select[aria-label="Agent"]')?.value === 'build' &&
        document.querySelector('select[aria-label="模型"]')?.value === 'demo/code',
    )
    await button('上下文与费用').click()
    const details = page.getByLabel('用量详情')
    await details.waitFor()
    assert.match(await details.innerText(), /128 \/ 64,000 tokens/)
    assert.match(await details.innerText(), /会话估算费用/)
    await button('压缩上下文').waitFor()
    const popupBox = await details.boundingBox()
    const triggerBox = await button('上下文与费用').boundingBox()
    assert.ok(Math.abs(popupBox.x + popupBox.width - triggerBox.x - triggerBox.width) < 2)
    assert.ok(Math.abs(popupBox.y + popupBox.height - triggerBox.y + 8) < 2)
    await page.screenshot({ path: path.join(output, 'usage.png'), scale: 'css' })
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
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
    assert.equal(
      await page.evaluate(
        (port) =>
          new Promise((resolve) => {
            const logo = new Image()
            logo.onload = () => resolve('loaded')
            logo.onerror = () => resolve('blocked')
            logo.src = 'http://127.0.0.1:' + port + '/logos/fixture.svg'
          }),
        decoy.address().port,
      ),
      'blocked',
    )
    await page.evaluate(() => {
      performance.clearResourceTimings()
      performance.setResourceTimingBufferSize(5000)
    })
    assert.equal(hits, 0)
    assert.equal((await fetch(new URL('/api/path', page.url()))).status, 403)
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
    console.log('✓ Blocked other origins and unauthenticated access')
    await visible('你好')
    assert.equal(await page.locator('option[value="demo/extra"]').count(), 1)
    await page.getByLabel('Agent', exact).selectOption('helper')
    await page.getByLabel('Agent', exact).selectOption('build')
    await input.fill('/update')
    await page.locator('.suggestions button').first().click()
    await input.press('Enter')
    await visible('收到：/update')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('服务端操作').click()
    const operation = page.getByLabel('操作类型', exact)
    const params = page.getByLabel('请求参数', exact)
    await page.waitForFunction(() =>
      document.querySelector('textarea[aria-label="请求参数"]')?.value.includes('default_agent'),
    )
    await page.screenshot({ path: path.join(output, 'server-actions.png') })
    const runAction = async (path, method = 'POST', save = '执行') => {
      const done = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api' + path && r.request().method() === method,
      )
      await page.evaluate(() => {
        window.confirm = () => true
      })
      await button(save).click()
      const response = await done
      assert.equal(response.status(), 200)
      await page.getByLabel('服务端结果', exact).waitFor()
      return response.request().postDataJSON()
    }
    assert.equal((await runAction('/config', 'PATCH', '保存配置')).model, 'demo/code')
    await operation.selectOption('执行 Shell 命令')
    await page.getByLabel('命令', exact).fill('pwd')
    assert.equal((await runAction('/session/ses_demo/shell')).command, 'pwd')
    await operation.selectOption('初始化会话')
    assert.equal((await runAction('/session/ses_demo/init')).providerID, 'demo')
    await operation.selectOption('其他接口')
    await page.getByLabel('接口模板', exact).selectOption('GET /provider')
    await button('读取').click()
    await page.getByLabel('服务端结果', exact).waitFor()
    assert.match(await page.getByLabel('服务端结果', exact).innerText(), /connected/)
    await button('关闭服务端操作').click()
    await button('管理消息').first().click()
    const part = JSON.parse(await params.inputValue())
    await params.fill(JSON.stringify({ ...part, text: '已编辑片段' }))
    await runAction('/session/ses_demo/message/' + part.messageID + '/part/' + part.id, 'PATCH')
    await button('关闭服务端操作').click()
    await visible('已编辑片段')
    await button('变更').click()
    await page.locator('.ins-change summary').first().click()
    await page.locator('.ins-patch').first().waitFor()
    await button('关闭面板').click()
    await input.fill('@/work/shared/test.md')
    assert.equal(await input.inputValue(), '@/work/shared/test.md')
    await button('/work/shared/test.md').click()
    const outside = page.waitForRequest((r) => r.url().includes('/prompt_async'))
    await send('引用外部文件')
    assert.equal(
      (await outside).postDataJSON().parts.find((p) => p.type === 'file').url,
      'file:///work/shared/test.md',
    )
    await visible('收到：引用外部文件')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('工具').click()
    await button('详情').click()
    await page.getByLabel('服务端结果', exact).waitFor()
    await button('关闭服务端操作').click()
    await button('断开').click()
    await runAction('/mcp/test/disconnect')
    await button('关闭服务端操作').click()
    await button('重置').click()
    assert.equal((await runAction('/experimental/worktree/reset')).directory, '/work/tree')
    await button('关闭服务端操作').click()
    await button('应用补丁').click()
    await page.getByLabel('Git 补丁', exact).fill('example')
    assert.equal((await runAction('/vcs/apply')).patch, 'example')
    await button('关闭服务端操作').click()
    await button('关闭面板').click()
    await send('[查看文件](README.md#L1)')
    await button('查看文件').click()
    await button('引用文件').waitFor()
    await button('关闭面板').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log(
      '✓ Full models, agents, commands, paged history, config, shell, init, parts, MCP, worktrees and file links',
    )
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
    await page.screenshot({ path: path.join(output, 'approval-card.png'), scale: 'css' })
    await button('允许一次').click()
    await visible('收到：once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('快速批准').click()
    await page.getByLabel('启用快速批准', exact).check()
    const allDirs = page.getByLabel('自动批准所有外部目录', exact)
    const dirList = page.getByLabel('自动批准的外部目录', exact)
    assert.equal(await allDirs.isChecked(), true)
    assert.equal(await dirList.count(), 0)
    await page.getByLabel('自动批准常用查询命令', exact).check()
    await page.screenshot({ path: path.join(output, 'approval-settings.png'), scale: 'css' })
    await button('保存规则').click()
    const auto = page.waitForRequest(
      (r) => r.url().includes('/permission/') && r.method() === 'POST',
    )
    await send('开发命令')
    assert.deepEqual((await auto).postDataJSON(), { reply: 'once' })
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('危险命令')
    await button('拒绝').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('快速批准 · 开').click()
    await button('命令').click()
    await page.getByText('从命令提取规则', exact).click()
    await page.getByLabel('待检查的命令', exact).fill('env CI=1 npm test\ngit status')
    await visible('需开启「逐条检查组合命令」')
    await page.getByLabel('逐条检查组合命令', exact).check()
    await page.getByLabel('始终审核的命令', exact).fill('npm test')
    await visible('需手动确认 · npm test')
    await page.getByLabel('逐条检查组合命令', exact).uncheck()
    await button('保存规则').click()
    await send('开发命令')
    await button('拒绝').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    const directoryReply = page.waitForRequest(
      (r) => r.url().includes('/permission/') && r.method() === 'POST',
    )
    await send('请求外部目录')
    assert.deepEqual((await directoryReply).postDataJSON(), { reply: 'once' })
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('快速批准 · 开').click()
    await allDirs.uncheck()
    await dirList.fill('/other')
    await button('保存规则').click()
    await send('请求外部目录')
    await button('拒绝').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('快速批准 · 开').click()
    assert.equal(await dirList.inputValue(), '/other')
    await allDirs.check()
    await button('保存规则').click()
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
    assert.equal(await page.getByLabel('自动批准的命令', exact).inputValue(), 'example-tool check')
    await button('保存规则').click()
    await visible('收到：once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('快速批准 · 开').click()
    await button('取消').click()
    await send('组合请求')
    await button('添加快速规则').click()
    await page.getByLabel('逐条检查组合命令', exact).check()
    await button('sample-tool check *').click()
    await visible('匹配，保存后可自动批准')
    await page.screenshot({ path: path.join(output, 'approval-prefix.png'), scale: 'css' })
    await button('保存规则').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    const repeated = page.waitForRequest(
      (r) => r.url().includes('/permission/') && r.method() === 'POST',
    )
    await send('变更参数')
    assert.equal((await repeated).postDataJSON().reply, 'once')
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('组合危险')
    await button('拒绝').click()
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
    await require('./session-ui.cjs')({ page, input, button, output })
    await button('终端').click()
    const connection = page.waitForEvent('websocket')
    await button('新建终端').click()
    const ws = await connection
    assert.ok(ws.url().includes('/api/pty/'))
    assert.equal(new URL(ws.url()).searchParams.get('ticket'), 'test-ticket')
    await page.waitForFunction(() =>
      document.querySelector('.xterm-rows')?.textContent.includes('Fixture terminal'),
    )
    await button('结束终端').click()
    await button('结束').click()
    await button('关闭面板').click()
    console.log('✓ Opened and closed the fixture terminal through the authenticated WebSocket')
    await button('断开连接').click()
    await button('高级设置').click()
    await visible(productName)
    await page.locator('.con-brand img').evaluate((mark) => mark.decode())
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
    const host = page.locator('input[name="host"]')
    assert.equal(await host.getAttribute('data-slot'), 'input')
    assert.equal(await host.evaluate((el) => getComputedStyle(el).height), '36px')
    assert.notEqual(await host.evaluate((el) => getComputedStyle(el).boxShadow), 'none')
    await host.fill('fixture-host')
    const themeColor = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      )
    assert.equal(await themeColor(), '#fdfcfa')
    await button('深色').click()
    await page.waitForSelector('html[data-theme="dark"]')
    assert.equal(await themeColor(), '#120f0e')
    await page.screenshot({
      path: path.join(output, 'connection-dark.png'),
      scale: 'css',
      animations: 'disabled',
    })
    assert.equal(
      await host.evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(24, 23, 21)',
    )
    assert.equal(await host.inputValue(), 'fixture-host')
    await button('浅色').click()
    await page.waitForSelector('html[data-theme="light"]')
    assert.deepEqual(await unexpectedResources(), [])
    assert.equal(hits, 0)
    console.log(
      '✓ Local OpenChamber controls and themes, blocked external logo, no unexpected origins',
    )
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
