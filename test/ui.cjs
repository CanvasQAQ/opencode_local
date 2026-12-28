'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { _electron } = require('playwright')
const { productName } = require('../package.json')
const { setting, disconnect, waitForDesktop } = require('./navigation.cjs')

const output = path.resolve(__dirname, '../.work')
const scope = process.argv[2] || 'main'
const checks = {
  settings: ['settings'],
  sidebar: ['sidebar'],
  navigation: ['settings', 'sidebar'],
  connect: ['connect'],
  service: ['service'],
  session: ['session'],
  composer: ['composer'],
  workbench: ['workbench'],
  agents: ['agents'],
  cursor: ['cursor'],
  todos: ['todos'],
  consultation: ['consultation'],
  inspector: ['inspector'],
  reminders: ['reminders'],
  terminal: ['terminal'],
  tools: ['consultation', 'terminal', 'todos', 'connect'],
  'plugin-manager': ['plugin-manager', 'remote-plugins', 'plugin-safety', 'plugin-events'],
  'chat-files': ['chat-files'],
  'message-copy': ['message-copy'],
}
const profile = {
  id: 'mock',
  auto: true,
  host: 'test.example',
  prefix: 'fixture-prefix',
  startService: true,
  user: '',
  port: 4096,
  workspace: {
    projects: scope === 'service' ? ['/work/demo-link', '/work/other'] : ['/work/demo-link'],
    directory: '/work/demo-link',
    sessionID: 'ses_demo',
  },
}

async function run() {
  if (!Object.hasOwn(checks, scope) && !['main', 'core', 'plugin'].includes(scope))
    throw Error(
      'Unknown UI test. Choose main, core, restore, plugin or ' + Object.keys(checks).join(', '),
    )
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
    const env = { ...process.env, CHAMBER_TEST_DATA: data, CHAMBER_TEST_NODE: process.execPath }
    delete env.ELECTRON_RUN_AS_NODE
    app = await _electron.launch({
      args: [path.join(__dirname, 'fake-main.cjs')],
      env,
      timeout: 20000,
    })
    page = await app.firstWindow({ timeout: 15000 })
    page.setDefaultTimeout(9000)
    const errors = []
    page.on('pageerror', (error) => {
      errors.push(error.message)
      console.error(error.stack)
    })
    const exact = { exact: true }
    const button = (name) => page.getByRole('button', { name, exact: true })
    const option = (name) => page.getByRole('option', { name, exact: true })
    const choose = async (label, name) => {
      await button(label).click()
      await option(name).click()
      await page.getByRole('button', { name: label, exact: true, expanded: false }).waitFor()
    }
    const visible = (text) => page.getByText(text, exact).first().waitFor()
    const input = page.getByLabel('消息', exact)
    async function send(text) {
      await page.getByRole('dialog', { name: '快速批准' }).waitFor({ state: 'hidden' })
      await input.fill(text)
      await input.press('Enter')
    }
    const historyRequests = () =>
      app.evaluate(({ app }) =>
        app.requests.filter((r) => r.path === '/session/ses_demo/message').map((r) => r.url),
      )
    await visible('已有回复')
    assert.equal(await page.getByText('你好', exact).count(), 0)
    assert.equal((await historyRequests()).length, 1)
    await button('展开更早的消息').click()
    await app.evaluate(({ app }) => app.releaseHistory())
    await visible('你好')
    assert.equal((await historyRequests()).length, 2)
    console.log('✓ Displayed latest reply before slow history, fetched each page once')
    await input.waitFor()
    assert.equal(await page.title(), productName)
    await button('设置').waitFor()
    assert.equal(await button('切换主机').count(), 0)
    await button('新建会话').waitFor()
    assert.doesNotMatch(await page.locator('.sidebar').innerText(), /test\.example/)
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
    if (!checks[scope])
      await page.screenshot({ path: path.join(output, 'workspace.png'), scale: 'css' })
    await page.waitForFunction(
      () =>
        document.querySelector('button[aria-label="Agent"]')?.value === 'build' &&
        document.querySelector('button[aria-label="模型与思考强度"]')?.value === 'demo/code',
    )
    const picker = button('模型与思考强度')
    async function renameDemo() {
      await button('会话操作').click()
      await button('重命名').click()
      await page.getByLabel('会话名称', exact).fill('更名测试')
      await button('保存').click()
      await button('更名测试').waitFor()
    }
    async function forkDemo() {
      await button('会话操作').click()
      await button('分叉会话').click()
      await button('分支会话').waitFor()
    }
    const fixture = { app, page, button, option, input, send, visible, output, data }
    async function runChecks(names) {
      for (const name of names) {
        if (name === 'connect') {
          await disconnect(button)
          await visible('连接')
        }
        await require('./' + name + '-ui.cjs')(fixture)
      }
    }
    if (checks[scope]) {
      if (scope === 'session' || scope === 'composer') {
        await renameDemo()
        await forkDemo()
        await button('分支会话').click()
      }
      await runChecks(checks[scope])
      assert.deepEqual(errors, [])
      assert.equal(hits, 0)
      assert.deepEqual(await unexpectedResources(), [])
      return
    }
    const trigger = button('上下文与费用')
    const details = page.getByLabel('用量详情')
    const hint = page.getByRole('tooltip', { name: '上下文已用 37%' })
    assert.equal(await trigger.innerText(), '')
    await picker.focus()
    await page.keyboard.press('Tab')
    await hint.waitFor()
    await page.screenshot({ path: path.join(output, 'usage-hover.png'), scale: 'css' })
    await trigger.click()
    await details.waitFor()
    await hint.waitFor({ state: 'hidden' })
    await details.getByText('预估费用').waitFor()
    assert.match(await details.innerText(), /23,680 \/ 64,000 tokens/)
    assert.match(await details.innerText(), /\$0\.0488/)
    assert.equal(await details.getByRole('progressbar').getAttribute('value'), '37')
    assert.equal(await details.getByText('缓存读取').isVisible(), false)
    await button('压缩上下文').waitFor()
    const popupBox = await details.boundingBox()
    const triggerBox = await trigger.boundingBox()
    assert.ok(Math.abs(popupBox.x + popupBox.width - triggerBox.x - triggerBox.width) < 2)
    assert.ok(Math.abs(popupBox.y + popupBox.height - triggerBox.y + 8) < 2)
    await page.screenshot({ path: path.join(output, 'usage.png'), scale: 'css' })
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
    await input.fill('用量面板测试草稿')
    await page.mouse.move(20, 20)
    await picker.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await details.waitFor()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Space')
    await visible('缓存读取')
    assert.match(await details.innerText(), /8,192/)
    await input.click()
    await details.waitFor({ state: 'hidden' })
    await page.evaluate(() => {
      window.confirm = (message) => {
        window.lastConfirmation = message
        return false
      }
    })
    await trigger.click()
    await button('压缩上下文').click()
    await details.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.lastConfirmation), '压缩当前会话上下文？')
    assert.equal(await input.inputValue(), '用量面板测试草稿')
    await input.fill('')
    console.log(
      '✓ Previewed context, expanded token details and cancelled compaction without losing the draft',
    )
    console.log('✓ Restored workspace and selected named Agent and model defaults')
    await require('./inspector-ui.cjs')({ page, app, data, input, button, output })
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
    const panel = page.getByLabel('模型选择', exact)
    const query = page.getByLabel('搜索模型', exact)
    const effort = page.getByRole('group', { name: '思考强度', exact: true })
    await input.fill('保留模型选择前的草稿')
    await picker.click()
    await panel.waitFor()
    assert.equal(await query.evaluate((el) => el === document.activeElement), true)
    assert.equal(await effort.getByRole('button', { pressed: true }).innerText(), '默认')
    await page.screenshot({ path: path.join(output, 'model-picker.png'), scale: 'css' })
    await query.fill('local preview')
    await page.keyboard.press('Enter')
    await button('最低').waitFor()
    assert.equal(await button('极高').count(), 0)
    await button('高').click()
    await panel.waitFor({ state: 'hidden' })
    assert.match(await picker.innerText(), /Preview.*高/s)
    await picker.click()
    await button('Extra').click()
    assert.equal(await effort.getByRole('button', { pressed: true }).innerText(), '默认')
    await button('custom').click()
    assert.match(await picker.innerText(), /custom/)
    await picker.click()
    await button('Fast').click()
    await panel.waitFor({ state: 'hidden' })
    assert.equal(await picker.innerText(), 'Fast')
    await picker.click()
    await query.fill('not-a-model')
    await visible('未找到模型')
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    assert.equal(await picker.innerText(), 'Fast')
    await picker.click()
    await query.fill('demo/code')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await button('默认').waitFor()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    await panel.waitFor({ state: 'hidden' })
    assert.match(await picker.innerText(), /示例模型.*低/s)
    await picker.click()
    await button('默认').click()
    assert.equal(await input.inputValue(), '保留模型选择前的草稿')
    await input.fill('')
    console.log(
      '✓ Combined model and reasoning selection, search, keyboard, custom and absent variants',
    )
    await input.fill('选择 Agent 时保留草稿')
    await button('Agent').press('ArrowDown')
    await option('build').waitFor()
    assert.equal(await option('build').getAttribute('aria-selected'), 'true')
    await page.screenshot({ path: path.join(output, 'agent-select.png'), scale: 'css' })
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Agent', exact: true, expanded: false }).waitFor()
    assert.equal(await button('Agent').getAttribute('value'), 'helper')
    await button('Agent').press('Space')
    await option('plan').waitFor()
    await page.keyboard.press('p')
    await page.keyboard.press('Enter')
    assert.equal(await button('Agent').getAttribute('value'), 'plan')
    await choose('Agent', 'build')
    assert.equal(await input.inputValue(), '选择 Agent 时保留草稿')
    await input.fill('/update')
    await page.locator('.suggestions button').first().click()
    await input.press('Enter')
    await visible('收到：/update')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('管理服务').click()
    await button('服务端操作').click()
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
    await button('操作类型').click()
    await page.getByLabel('搜索操作类型', exact).fill('shell')
    await page.keyboard.press('Escape')
    assert.equal(await button('操作类型').getAttribute('value'), '项目配置')
    assert.equal(await button('操作类型').evaluate((el) => document.activeElement === el), true)
    await choose('操作类型', '执行 Shell 命令')
    await page.getByLabel('命令', exact).fill('pwd')
    assert.equal((await runAction('/session/ses_demo/shell')).command, 'pwd')
    await choose('操作类型', '初始化会话')
    assert.equal((await runAction('/session/ses_demo/init')).providerID, 'demo')
    await choose('操作类型', '其他接口')
    await choose('请求方法', 'PATCH')
    await button('接口模板').click()
    await page.getByLabel('搜索接口模板', exact).fill('GET provider')
    await option('GET /provider').waitFor()
    await page.screenshot({ path: path.join(output, 'api-select.png'), scale: 'css' })
    await option('GET /provider').click()
    assert.equal(await button('请求方法').getAttribute('value'), 'GET')
    await button('读取').click()
    await page.getByLabel('服务端结果', exact).waitFor()
    assert.match(await page.getByLabel('服务端结果', exact).innerText(), /connected/)
    await button('关闭服务端操作').click()
    await button('管理消息').first().click()
    await button('消息片段').click()
    await page.getByRole('option').first().waitFor()
    await page.keyboard.press('Escape')
    const part = JSON.parse(await params.inputValue())
    await params.fill(JSON.stringify({ ...part, text: '已编辑片段' }))
    await runAction('/session/ses_demo/message/' + part.messageID + '/part/' + part.id, 'PATCH')
    await button('关闭服务端操作').click()
    await visible('已编辑片段')
    await button('文件').click()
    await choose('搜索范围', '内容')
    await choose('搜索范围', '文件名')
    await page.getByLabel('项目检查器').getByRole('button', { name: '变更', exact: true }).click()
    await choose('变更范围', '工作区')
    await choose('变更范围', '本次会话')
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
    await require('./reminders-ui.cjs')({ app, page, send, input, button })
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
    assert.equal(await button('自动批准设置').count(), 0)
    // Only the referenced tool carries the full command, including the joiner.
    await send('组合请求')
    const command = 'env CI=1 sample-tool check --file a &&\n  git status --short'
    await page.getByRole('region', { name: '权限请求内容' }).getByText(command, exact).waitFor()
    await page.locator('.transcript details.turnActivity:not([open]) > summary').last().waitFor()
    assert.doesNotMatch(await page.locator('.transcript').innerText(), /sample-tool check/)
    await page.screenshot({ path: path.join(output, 'opencode-approval.png'), scale: 'css' })
    await button('拒绝').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    if (scope === 'plugin') {
      const pluginVersion = require('../modules/auto-approval/manifest.json').version
      await app.evaluate(
        ({ dialog }, file) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
          dialog.showMessageBox = async () => ({ response: 1 })
        },
        path.resolve('dist/plugins/quick-approval-' + pluginVersion + '.chamber-plugin'),
      )
      await setting(button, '插件管理')
      await page.screenshot({ path: path.join(output, 'plugin-install.png'), scale: 'css' })
      await button('从文件安装').click()
      await button('卸载插件').waitFor()
      const plugins = require('../desktop/plugins.cjs')
      const installed = plugins.createPlugins(data)
      const [info] = installed.status()
      assert.equal(info.id, 'permission-review')
      assert.equal(info.runtime, 'native')
      assert.ok(installed.asset('/plugin/' + info.digest + '.js'))
      const [{ file }] = JSON.parse(fs.readFileSync(path.join(data, 'plugins', 'index.json')))
      const installedFile = path.join(data, 'plugins', file)
      const originalBytes = fs.readFileSync(installedFile)
      const modified = JSON.parse(originalBytes)
      modified.payload += ' '
      fs.writeFileSync(installedFile, JSON.stringify(modified))
      assert.ok(plugins.createPlugins(data).status()[0].problem)
      fs.writeFileSync(installedFile, originalBytes)
      await button('关闭设置').click()
      const shield = button('自动批准设置')
      const menu = page.getByRole('dialog', { name: '自动批准', exact: true })
      const approvalSwitch = menu.getByRole('switch', { name: '自动批准' })
      const settings = page.getByRole('dialog', { name: '快速批准' })
      const history = page.getByRole('dialog', { name: '批准记录' })
      const openApproval = async () => {
        await shield.click()
        await menu.getByRole('button', { name: '规则设置' }).click()
        await settings.waitFor()
        await menu.waitFor({ state: 'hidden' })
      }
      assert.equal(await shield.innerText(), '')
      assert.equal(await shield.getAttribute('aria-haspopup'), 'dialog')
      await shield.hover()
      await page.getByRole('tooltip', { name: '自动批准已关闭' }).waitFor()
      await shield.press('Enter')
      await menu.getByText('项目全部会话', exact).waitFor()
      assert.equal(await approvalSwitch.isChecked(), false)
      await page.keyboard.press('Tab')
      assert.equal(await approvalSwitch.evaluate((el) => el === document.activeElement), true)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      assert.equal(await shield.getAttribute('data-enabled'), 'false')
      await shield.click()
      await button('批准记录').click()
      await history.getByText('本项目暂无批准记录').waitFor()
      await page.keyboard.press('Escape')
      await history.waitFor({ state: 'hidden' })
      assert.equal(await shield.evaluate((el) => el === document.activeElement), true)
      const expectOnce = async (trigger) => {
        const reply = page.waitForRequest(
          (r) => r.url().includes('/permission/') && r.method() === 'POST',
        )
        await trigger()
        assert.deepEqual((await reply).postDataJSON(), { reply: 'once' })
        await button('停止生成').waitFor({ state: 'hidden' })
      }
      // First use, with no open settings and no prior opt-in.
      await send('未匹配命令')
      await button('添加快速规则').click()
      const prefixRule = page.getByRole('radio', { name: /命令前缀.*example-tool check \*/ })
      const exactRule = page.getByRole('radio', { name: /完整命令.*example-tool check/ })
      assert.equal(await prefixRule.isChecked(), true)
      await exactRule.check()
      assert.equal(await prefixRule.isChecked(), false)
      assert.equal(await button('生效范围').getAttribute('value'), 'project')
      await page.keyboard.press('Escape')
      await button('允许一次').waitFor()
      assert.equal(await shield.getAttribute('data-enabled'), 'false')
      await button('添加快速规则').click()
      assert.equal(await prefixRule.isChecked(), true)
      await expectOnce(() => button('添加并启用').click())
      await button('新建会话').click()
      assert.match(await shield.getAttribute('aria-description'), /项目全部会话/)
      await expectOnce(() => send('未匹配命令'))
      await button('示例会话').click()
      await openApproval()
      assert.equal(await button('生效范围').getAttribute('value'), 'project')
      await button('命令').click()
      const commands = page.getByLabel('自动批准的命令', exact)
      assert.equal(await commands.inputValue(), 'example-tool check *')
      await button('记录').click()
      assert.equal(await settings.getByText('example-tool check', exact).count(), 2)
      await button('取消').click()
      assert.equal(await shield.innerText(), '')
      await shield.click()
      assert.equal(await approvalSwitch.isChecked(), true)
      await approvalSwitch.click()
      assert.equal(await approvalSwitch.isChecked(), false)
      await page.keyboard.press('Escape')
      assert.equal(await settings.isVisible(), false)
      await send('未匹配命令')
      await button('启用已有规则').click()
      assert.equal(await button('生效范围').getAttribute('value'), 'project')
      await choose('生效范围', '当前会话及子会话')
      await expectOnce(() => button('启用并批准').click())
      await shield.click()
      await menu.getByText('当前会话及子会话', exact).waitFor()
      await shield.click()
      await menu.waitFor({ state: 'hidden' })
      await openApproval()
      assert.equal(await button('生效范围').getAttribute('value'), 'session')
      await button('取消').click()
      await page
        .getByLabel('会话列表', exact)
        .getByRole('button', { name: '新建会话', exact: true })
        .click()
      assert.equal(await shield.getAttribute('data-enabled'), 'false')
      await button('示例会话').click()
      await openApproval()
      assert.equal(await button('生效范围').getAttribute('value'), 'project')
      assert.equal(await page.getByLabel('启用快速批准', exact).isChecked(), false)
      await page.getByLabel('启用快速批准', exact).check()
      await button('生效范围').click()
      await option('当前会话及子会话').waitFor()
      await page.keyboard.press('Escape')
      await button('保存规则').waitFor()
      const dirList = page.getByLabel('自动批准的外部目录', exact)
      assert.equal(await dirList.inputValue(), '')
      const trust = page.getByLabel('信任项目开发命令', exact)
      assert.equal(await trust.isChecked(), false)
      await trust.check()
      await page.getByLabel('自动批准常用查询命令', exact).check()
      await page.screenshot({ path: path.join(output, 'approval-settings.png'), scale: 'css' })
      await button('保存规则').click()
      await expectOnce(() => send('开发命令'))
      await send('危险命令')
      await button('拒绝').waitFor()
      assert.equal(await button('添加快速规则').count(), 0)
      await button('拒绝').click()
      await button('停止生成').waitFor({ state: 'hidden' })
      await openApproval()
      await button('命令').click()
      await page.getByText('从命令提取规则', exact).click()
      await page.getByLabel('命令原文', exact).fill('env CI=1 npm test\ngit status')
      await button('git status *').waitFor()
      assert.equal(await settings.getByRole('status').count(), 0)
      await page.getByLabel('始终审核的命令', exact).fill('npm test')
      await button('保存规则').click()
      await send('开发命令')
      await button('拒绝').waitFor()
      assert.equal(await button('添加快速规则').count(), 0)
      await button('拒绝').click()
      await button('停止生成').waitFor({ state: 'hidden' })
      await send('请求外部目录')
      await button('添加快速规则').click()
      await visible('/work/shared')
      await expectOnce(() => button('添加并批准').click())
      await openApproval()
      assert.equal(await dirList.inputValue(), '/work/shared')
      await dirList.fill('/other')
      await button('保存规则').click()
      await send('请求外部目录')
      await button('拒绝').click()
      await button('停止生成').waitFor({ state: 'hidden' })
      await openApproval()
      assert.equal(await dirList.inputValue(), '/other')
      await button('保存规则').click()
      await button('停止生成').waitFor({ state: 'hidden' })
      await expectOnce(() => send('查询命令'))
      await send('组合请求')
      await button('添加快速规则').click()
      assert.equal(
        await page.getByRole('radio', { name: /命令前缀.*sample-tool check \*/ }).isChecked(),
        true,
      )
      await page.screenshot({ path: path.join(output, 'approval-prefix.png'), scale: 'css' })
      await expectOnce(() => button('添加并批准').click())
      await expectOnce(() => send('变更参数'))
      await openApproval()
      await button('命令').click()
      assert.equal(await commands.inputValue(), 'example-tool check *\nsample-tool check *')
      assert.equal(await page.getByLabel('逐条检查组合命令', exact).isChecked(), true)
      assert.equal(await page.getByLabel('始终审核的命令', exact).inputValue(), 'npm test')
      await button('取消').click()
      await shield.click()
      await button('批准记录').click()
      await history.getByText('sample-tool check --file b · git status --short', exact).waitFor()
      assert.equal(await history.getByText(/命中 sample-tool check \*/).count(), 2)
      assert.equal(await history.getByRole('button').count(), 1)
      await page.screenshot({ path: path.join(output, 'approval-records.png'), scale: 'css' })
      await button('关闭窗口').click()
      await send('组合危险')
      await button('拒绝').click()
      await button('停止生成').waitFor({ state: 'hidden' })
      await openApproval()
      await choose('生效范围', '项目全部会话')
      assert.equal(await button('生效范围').getAttribute('value'), 'project')
      await button('保存规则').click()
      await page.getByRole('dialog', { name: '快速批准' }).waitFor({ state: 'hidden' })
      assert.match(await shield.getAttribute('aria-description'), /项目全部会话/)
      await openApproval()
      assert.equal(await page.getByLabel('启用快速批准', exact).isChecked(), true)
      await button('关闭窗口').click()
      assert.equal(await shield.getAttribute('data-enabled'), 'true')
      await require('./approval-projects-ui.cjs')({
        app,
        page,
        button,
        input,
        send,
        shield,
        approvalSwitch,
        history,
        openApproval,
        choose,
      })
      await page.mouse.move(20, 20)
      await page.screenshot({ path: path.join(output, 'plugin-toolbar.png'), scale: 'css' })
      const previewMenu = async (name) => {
        await shield.click()
        await menu.waitFor()
        const box = await menu.boundingBox()
        const icon = await shield.boundingBox()
        assert.ok(box.x >= 0 && box.y >= 0 && box.y + box.height < icon.y)
        assert.ok(Math.abs(box.x + box.width - icon.x - icon.width) < 1)
        const clip = {
          x: Math.floor(box.x) - 45,
          y: Math.floor(box.y) - 26,
          width: 365,
          height: 230,
        }
        await page.screenshot({ path: path.join(output, name), scale: 'css', clip })
      }
      await previewMenu('approval-menu.png')
      await input.click()
      await menu.waitFor({ state: 'hidden' })
      assert.equal(await shield.getAttribute('data-enabled'), 'true')
      const size = await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const original = win.getSize()
        win.setSize(880, 600)
        return original
      })
      await setting(button, '深色')
      await page.waitForFunction(
        () => innerWidth <= 880 && document.documentElement.dataset.theme === 'dark',
      )
      await previewMenu('approval-menu-dark.png')
      await approvalSwitch.click()
      assert.equal(await approvalSwitch.isChecked(), false)
      await approvalSwitch.click()
      await menu.getByRole('switch', { checked: true }).waitFor()
      assert.match(await shield.getAttribute('aria-description'), /项目全部会话/)
      await page.keyboard.press('Escape')
      await setting(button, '跟随系统')
      await setting(button, '浅色')
      await app.evaluate(
        ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
        size,
      )
      await setting(button, '插件管理')
      await button('插件详情').click()
      await page.getByText(info.id, exact).waitFor()
      await button('固定到工具栏 自动批准设置').click()
      await page
        .getByRole('button', { name: '固定到工具栏 自动批准设置', pressed: false })
        .waitFor()
      await button('关闭设置').click()
      // Even unpinned, an active approval plugin must always offer its switch.
      await shield.click()
      await approvalSwitch.click()
      await shield.waitFor({ state: 'detached' })
      await setting(button, '插件管理')
      await button('插件设置').click()
      await page.getByRole('dialog', { name: '快速批准' }).waitFor()
      assert.equal(await page.getByLabel('启用快速批准', exact).isChecked(), false)
      await button('关闭窗口').click()
      await send('查询命令')
      await button('拒绝').click()
      await visible('收到：reject')
      await button('停止生成').waitFor({ state: 'hidden' })
      console.log(
        '✓ Added and reactivated rules, matched repeated commands and new arguments, and checked approval history',
      )
      await input.fill('保留安装前的草稿')
      await setting(button, '插件管理')
      await button('卸载插件').click()
      await button('确认卸载').click()
      await visible('尚未安装插件')
      await button('关闭设置').click()
      await button('自动批准设置').waitFor({ state: 'detached' })
      assert.equal(await input.inputValue(), '保留安装前的草稿')
      await input.fill('')
      await runChecks(checks['plugin-manager'])
    }
    await send('查询命令')
    await button('允许一次').waitFor()
    assert.equal(await button('添加快速规则').count(), 0)
    await button('拒绝').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    await send('长任务')
    await button('停止生成').waitFor()
    await trigger.click()
    assert.equal(await button('压缩上下文').isDisabled(), true)
    await page.keyboard.press('Escape')
    await button('停止生成').click()
    await button('停止生成').waitFor({ state: 'hidden' })
    console.log('✓ Stopped a running session')
    await button('文件').click()
    await button('README.md').click()
    await button('引用文件').click()
    await button('关闭面板').click()
    await picker.click()
    await button('高').click()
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
    await renameDemo()
    await button('添加项目').click()
    await page.getByLabel('项目路径', exact).fill('/work/demo-link')
    await button('打开此目录').click()
    await page.getByRole('dialog', { name: '添加项目' }).waitFor({ state: 'hidden' })
    await button('更名测试').click()
    await visible('已有回复')
    assert.equal(await page.getByText('服务器返回了不同的目录，请检查项目路径', exact).count(), 0)
    await waitForDesktop(page, async () => {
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
    assert.equal(await button('更名测试').count(), 1)
    assert.equal(await page.getByText('已有回复', exact).count(), 0)
    await send('第二个项目')
    await visible('收到：第二个项目')
    await button('更名测试').click()
    await visible('已有回复')
    assert.equal(await page.getByText('收到：第二个项目', exact).count(), 0)
    assert.deepEqual(errors, [])
    console.log('✓ Renamed a session, added a project, created a session and switched back')
    await send('长任务')
    await button('停止生成').waitFor()
    await page.waitForFunction(() => !document.querySelector('textarea[aria-label="消息"]').value)
    await input.fill('断线后必须手动恢复')
    await input.press('Alt+Enter')
    await button('移出队列').waitFor()
    await input.fill('断线时的草稿')
    await app.evaluate(({ app }) => app.testDrop())
    await page.getByText('连接中断，正在重新连接…').first().waitFor()
    await waitForDesktop(page, async () => (await window.desktop.read()).state.phase === 'online')
    assert.equal(await input.inputValue(), '断线时的草稿')
    await input.fill('')
    await visible('已有回复')
    await page.getByText('连接中断，正在重新连接…').first().waitFor({ state: 'hidden' })
    await page.getByText('同步中', exact).waitFor({ state: 'hidden' })
    await button('继续发送队列').waitFor()
    await button('停止生成').click()
    await button('发送').waitFor()
    await send('再次连接')
    await visible('收到：再次连接')
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('继续发送队列').waitFor()
    await button('移出队列').click()
    console.log('✓ Reconnected without losing or submitting the draft')
    await require('./service-ui.cjs')({ app, page, button, input, output, send })
    {
      const workspace = () =>
        page.evaluate(async () => (await window.desktop.read()).profiles[0].workspace)
      const before = await workspace()
      assert.equal(before.directory, '/work/demo')
      assert.ok(before.sessionID)
      const active = page.locator('.sessionLink[aria-current="page"]')
      const title = await active.getAttribute('title')
      const other = page.locator('.projects .item').filter({ has: button('other') })
      const removeOther = async (answer) => {
        await page.evaluate((answer) => {
          const original = window.confirm
          window.lastConfirmation = ''
          window.confirm = (message) => {
            window.confirm = original
            window.lastConfirmation = message
            return answer
          }
        }, answer)
        await other.hover()
        await other.getByRole('button', { name: '项目操作' }).click()
        await button('移除项目').click()
        assert.match(
          await page.evaluate(() => window.lastConfirmation),
          /\/work\/other.*远程文件和会话将保留/,
        )
      }
      await removeOther(false)
      assert.ok(await other.isVisible())
      assert.deepEqual(await workspace(), before)
      await removeOther(true)
      await other.waitFor({ state: 'detached' })
      await waitForDesktop(page, async () => {
        const { workspace } = (await window.desktop.read()).profiles[0]
        return !workspace.projects.includes('/work/other')
      })
      assert.deepEqual(await workspace(), { ...before, projects: ['/work/demo'], selections: [] })
      assert.equal(await active.getAttribute('title'), title)
      console.log('✓ Cancelled then confirmed project removal without changing the active session')
    }
    await forkDemo()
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
    await require('./composer-ui.cjs')({ page, input, button, send, visible, output })
    await send('![外部图片](http://127.0.0.1:' + decoy.address().port + '/image)')
    await button('停止生成').waitFor({ state: 'hidden' })
    assert.equal(hits, 0)
    assert.equal(await page.locator('.markdown img').count(), 0)
    console.log(
      '✓ Sent a configured slash command and queued prompt, blocked remote Markdown images',
    )
    await require('./message-copy-ui.cjs')(fixture)
    await page.screenshot({ path: path.join(output, 'message-copy.png'), scale: 'css' })
    await require('./chat-files-ui.cjs')({ page, app, data, input, button, output, send })
    assert.equal(hits, 0)
    await require('./session-ui.cjs')({ page, input, button, output })
    // The parallel runner schedules these independent checks in its second profile.
    if (scope !== 'core') await runChecks(checks.tools)
    assert.deepEqual(await unexpectedResources(), [])
    assert.equal(hits, 0)
    console.log(
      '✓ Local OpenChamber controls and themes, blocked external logo, no unexpected origins',
    )
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error(error)
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(output, scope + '-failure.png') }).catch(() => {})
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
