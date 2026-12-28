'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { _electron } = require('playwright')
const { createStore } = require('../desktop/store.cjs')
const { createLocalCache } = require('../desktop/local-cache.cjs')
const { setting, waitForDesktop } = require('./navigation.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-restore-'))
const directory = '/work/demo'
const output = path.resolve(__dirname, '../.work')
const store = createStore(dir)
function profile(host, auto = true) {
  const p = store.prepare({ host, auto, port: 4096 }).profile
  store.remember(p)
  store.workspace(p.id, { projects: [directory, '/work/other'], directory, sessionID: 'ses_demo' })
  store.opened(p.id, true)
  return p
}
async function run() {
  fs.mkdirSync(output, { recursive: true })
  const a = profile('one.example')
  const b = profile('two.example')
  const manual = profile('manual.example', false)
  store.preference({ key: 'pending', id: b.id, value: [[directory, ['ses_demo']]] })
  store.preference({ key: 'pending', id: manual.id, value: [[directory, ['ses_demo']]] })
  const offline = profile('unavailable.example')
  store.workspace(a.id, {
    projects: [directory, '/work/other'],
    directory,
    sessionID: 'ses_demo',
    focus: true,
  })
  const cache = createLocalCache({ dir, store, connections: { requireHost() {} } })
  try {
    await cache.run({ action: 'configure', limit: 64 })
    for (const { id, host } of [a, b, offline, manual]) {
      await cache.run({
        action: 'retain',
        id,
        directory,
        sessions: [
          { id: 'ses_demo', title: '上次会话', updated: Date.now() },
          { id: 'never', title: '未读过的会话', updated: Date.now() - 3600000 },
        ],
      })
      await cache.run({
        action: 'draft',
        id,
        directory,
        sessionID: 'ses_demo',
        text: '草稿 ' + host,
      })
      if (id === a.id) {
        await cache.run({
          action: 'draft',
          id,
          directory,
          sessionID: 'never',
          text: '上次未发送的指令',
        })
        await cache.run({ action: 'draft', id, directory, sessionID: '', text: '原有新会话草稿' })
      }
      await cache.run({
        action: 'save',
        id,
        directory,
        sessionID: 'ses_demo',
        title: '上次会话',
        rows: [
          ...Array.from({ length: id === a.id ? 110 : 0 }, (_, i) => ({
            role: 'assistant',
            id: 'mid' + i,
            text: '本地历史 ' + i,
            created: Date.now() - 200000 + i,
          })),
          { role: 'user', id: 'shared', text: '离线副本 ' + host, created: Date.now() },
        ],
      })
    }
  } finally {
    await cache.close()
  }
  const archive = path.join(dir, 'runtime.asar')
  await require('@electron/asar').createPackage(path.resolve(__dirname, '../desktop'), archive)
  const env = {
    ...process.env,
    CHAMBER_TEST_DATA: dir,
    CHAMBER_TEST_RESTORE: '1',
    CHAMBER_TEST_ASAR: archive,
  }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await _electron.launch({
    args: [path.join(__dirname, 'fake-main.cjs')],
    env,
    timeout: 20000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.stack))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByLabel('消息', { exact: true })
  const visible = (text) => page.getByText(text, { exact: true }).first().waitFor()
  try {
    await visible('离线副本 one.example')
    assert.equal(await button('发送').isDisabled(), true)
    assert.equal(await button('允许一次').count(), 0)
    const read = () => page.evaluate(() => window.desktop.read())
    const group = (host, dir = 'demo') =>
      page.getByRole('region', { name: dir + ' ' + host, exact: true })
    const tree = (host, dir = 'demo', expanded) =>
      page.getByRole('button', { name: dir + ' ' + host, exact: true, expanded })
    const session = (host) => group(host).getByRole('button', { name: '示例会话', exact: true })
    await group('manual.example').getByText('未读过的会话').waitFor()
    assert.equal(await input.inputValue(), '草稿 one.example')
    assert.equal(await page.locator('.transcript .localRow').count(), 75)
    await page.locator('.transcript').evaluate((el) => {
      el.scrollTop = 0
    })
    await visible('本地历史 0')
    await page.waitForFunction(() => document.querySelector('.transcript').scrollTop > 600)
    assert.equal(await page.locator('.transcript .localRow').count(), 111)
    await page.locator('.transcript').evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await setting(button, '本地数据')
    await page.getByLabel('本地缓存').selectOption('256')
    await waitForDesktop(page, async () => (await window.desktop.read()).cacheLimit === 256)
    await button('关闭设置').click()
    await visible('离线副本 one.example')
    await group('manual.example').getByText('未读过的会话').waitFor()
    assert.equal(await page.locator('.transcript .localRow').count(), 111)
    assert.deepEqual((await read()).states.map((s) => s.id).sort(), [a.id, b.id].sort())
    assert.equal(await page.locator('.projectGroup').count(), 8)
    await input.fill('慢连接期间继续写')
    await input.press('Enter')
    assert.equal(await input.inputValue(), '慢连接期间继续写')
    await tree('manual.example', 'demo', true).click()
    await tree('manual.example', 'other').click({ button: 'right' })
    await button('上移项目').click()
    await page.screenshot({ path: path.join(output, 'local-start.png'), scale: 'css' })
    await app.evaluate(({ app }) => {
      app.releaseHistory()
      app.releaseConnection()
    })
    await visible('已有回复')
    await waitForDesktop(
      page,
      async () =>
        (await window.desktop.read()).states.filter((s) => s.phase === 'online').length === 2,
    )
    assert.equal(await page.getByText('离线副本 one.example', { exact: true }).count(), 0)
    assert.equal(await input.inputValue(), '慢连接期间继续写')
    assert.ok(
      !(await app.evaluate(({ app }) =>
        [...app.fixtures.values()].some(({ fixture }) =>
          fixture.requests.some((r) => r.path.endsWith('/prompt_async')),
        ),
      )),
    )
    await group('one.example')
      .getByRole('button', { name: /本地草稿/ })
      .click()
    assert.equal(await input.inputValue(), '上次未发送的指令')
    assert.equal(await button('发送').isDisabled(), true)
    await button('追加到新会话草稿').click()
    assert.equal(await input.inputValue(), '原有新会话草稿\n\n上次未发送的指令')
    await input.fill('')
    const original = session('one.example')
    await original.click()
    assert.equal(await input.inputValue(), '慢连接期间继续写')
    await group('unavailable.example').getByText('上次会话').click()
    await visible('测试主机不可用')
    await visible('离线副本 unavailable.example')
    assert.equal(await button('发送').isDisabled(), true)
    await page.evaluate(() => {
      window.confirm = () => true
    })
    assert.equal(await input.inputValue(), '草稿 unavailable.example')
    await input.fill('还可以在离线时继续编辑')
    await button('查看日志').click()
    const log = page.getByRole('dialog', { name: '连接日志', exact: true })
    await log.getByText('SSH_REFUSED').waitFor()
    assert.equal(await log.getByLabel('筛选主机').inputValue(), offline.id)
    assert.doesNotMatch(await log.getByRole('list').innerText(), /已连接 OpenCode|草稿/)
    await button('关闭日志').click()
    assert.equal(await input.inputValue(), '还可以在离线时继续编辑')
    await button('重试').click()
    await visible('测试主机不可用')
    assert.equal(await input.inputValue(), '还可以在离线时继续编辑')
    await tree('unavailable.example').click({ button: 'right' })
    await button('移除项目').click()
    await waitForDesktop(
      page,
      async (id) => {
        const state = await window.desktop.read()
        const profile = state.profiles.find((p) => p.id === id)
        const cached = await window.desktop.cache({ action: 'search', term: 'unavailable.example' })
        return !profile.workspace.projects.includes('/work/demo') && cached.length === 0
      },
      offline.id,
    )
    await original.click()
    await visible('已有回复')
    console.log(
      '✓ Restored the last selected host and a read-only offline preview before SSH, isolated an unavailable host and skipped manual profiles',
    )

    // Exercise foreground suppression without actually activating the native window.
    await app.evaluate(({ app, BrowserWindow }) => {
      app.lastNotification = null
      BrowserWindow.getAllWindows()[0].isFocused = () => true
    })
    await input.fill('请求审批')
    await input.press('Enter')
    await button('允许一次').waitFor()
    await page.waitForTimeout(920)
    assert.equal(
      await app.evaluate(({ app }) => !!app.lastNotification?.body.includes('权限')),
      false,
    )
    await tree('one.example', 'other').click({ modifiers: ['ControlOrMeta'] })
    await original.getByLabel('有待处理请求').waitFor()
    assert.ok(await original.isVisible())
    await input.fill('留在 other 的草稿')
    await app.evaluate(async ({ app, BrowserWindow }) => {
      for (let i = 0; i < 80 && !app.lastNotification?.body.includes('权限'); i++)
        await new Promise((resolve) => setTimeout(resolve, 70))
      delete BrowserWindow.getAllWindows()[0].isFocused
      app.lastNotification.emit('click')
    })
    await button('允许一次').click()
    await visible('收到：once')
    await tree('one.example', 'other').click({ button: 'right' })
    await button('打开项目').click()
    assert.equal(await tree('one.example', 'other').getAttribute('aria-current'), 'location')
    assert.equal(await input.inputValue(), '留在 other 的草稿')
    await input.press('Enter')
    await visible('收到：留在 other 的草稿')
    await button('停止生成').waitFor({ state: 'hidden' })
    await original.click()
    await visible('收到：once')
    const saved = await page.evaluate(() => window.desktop.read())
    const workspace = saved.profiles.find((p) => p.host === 'one.example').workspace
    assert.equal(workspace.sessionID, 'ses_demo')
    assert.equal(workspace.selections[0][0], '/work/other')
    assert.ok(workspace.selections[0][1])
    assert.ok(!saved.states.some((s) => s.id === offline.id))
    await session('two.example').click()
    await visible('已有回复')
    await input.fill('重载后继续写')
    await tree('two.example').click({ button: 'right' })
    await button('管理连接').click()
    const hostBounds = await page.locator('.hostActions').boundingBox()
    const paneBounds = await page.locator('.settingsBody').boundingBox()
    assert.ok(hostBounds.y + hostBounds.height <= paneBounds.y + paneBounds.height)
    await page.getByLabel('显示名称').fill('二号机')
    await button('保存').click()
    await page.getByRole('region', { name: 'demo 二号机' }).waitFor()
    const firstHost = page.locator('.hostDetails').first()
    assert.ok((await firstHost.locator('b').boundingBox()).y >= paneBounds.y)
    await page.screenshot({ path: path.join(output, 'host-alias.png'), scale: 'css' })
    await firstHost.click()
    await page.getByLabel('显示名称').fill('尚未保存的名称')
    await button('常规').click()
    await button('主机').click()
    assert.equal(await firstHost.getAttribute('aria-expanded'), 'true')
    assert.equal(await page.getByLabel('显示名称').inputValue(), '尚未保存的名称')
    await page.getByLabel('显示名称').press('Escape')
    await button('常规').click()
    await page.getByRole('region', { name: '系统通知' }).waitFor()
    for (const [name, key, kind] of [
      ['权限请求和提问', 'requests', 'question'],
      ['下载结果', 'downloads', 'saved'],
      ['任务完成和后台更新', 'completions', 'finished'],
    ]) {
      const option = page.getByRole('switch', { name })
      await option.uncheck()
      await waitForDesktop(
        page,
        async (key) => !(await window.desktop.read()).preferences[key],
        key,
      )
      await app.evaluate(({ app }) => {
        app.lastNotification = null
      })
      await page.evaluate((kind) => window.desktop.remind('suppressed', kind, true), kind)
      assert.equal(await app.evaluate(({ app }) => !!app.lastNotification), false)
      await option.check()
      await waitForDesktop(page, async (key) => (await window.desktop.read()).preferences[key], key)
      await page.evaluate((kind) => window.desktop.remind('enabled', kind, true), kind)
      assert.equal(await app.evaluate(({ app }) => !!app.lastNotification), true)
    }
    await button('关闭设置').click()
    await waitForDesktop(
      page,
      async (id) =>
        (await window.desktop.cache({ action: 'drafts', id, directory: '/work/demo' })).some(
          (row) => row.text === '重载后继续写',
        ),
      b.id,
    )
    await page.reload()
    await visible('已有回复')
    assert.equal(await input.inputValue(), '重载后继续写')
    await tree('manual.example', 'demo', false).waitFor()
    assert.equal(
      (await read()).preferences.order.indexOf(manual.id + '\0/work/other') + 1,
      (await read()).preferences.order.indexOf(manual.id + '\0/work/demo'),
    )
    assert.equal(await group('二号机').locator('[aria-current=page]').count(), 1)
    await original.click()
    await visible('收到：once')
    await tree('one.example', 'other').click({ modifiers: ['ControlOrMeta'] })
    await visible('收到：留在 other 的草稿')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 600))
    await setting(button, '浅色')
    await setting(button, '深色')
    await page.screenshot({ path: path.join(output, 'workspace-dark.png'), scale: 'css' })
    await session('二号机').click()
    await visible('已有回复')
    await page.locator('button.newChat').click()
    await input.fill('重启客户端后继续编辑')
    await setting(button, '常规')
    await page.getByRole('switch', { name: '启动时恢复连接' }).uncheck()
    await waitForDesktop(page, async () => !(await window.desktop.read()).preferences.restore)
    await button('关闭设置').click()
    await waitForDesktop(
      page,
      async (id) =>
        (await window.desktop.cache({ action: 'drafts', id, directory: '/work/demo' })).some(
          (row) => row.id === '' && row.text === '重启客户端后继续编辑',
        ),
      b.id,
    )
    assert.deepEqual(errors, [])
    console.log(
      '✓ Delivered a previously silent request across projects and restored per-project selections after a renderer restart',
    )
  } catch (e) {
    await page.screenshot({ path: path.join(output, 'restore-failure.png') }).catch(() => {})
    console.error(
      errors,
      await page
        .locator('body')
        .innerText()
        .catch(() => ''),
    )
    throw e
  } finally {
    await app
      .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
      .catch(() => {})
    await app.close()
  }
  const restarted = await _electron.launch({
    args: [path.join(__dirname, 'fake-main.cjs')],
    env,
    timeout: 20000,
  })
  const restartedPage = await restarted.firstWindow()
  try {
    const page = restartedPage
    page.on('pageerror', (e) => console.error(e.stack))
    page.setDefaultTimeout(9000)
    const read = () => page.evaluate(() => window.desktop.read())
    await page.waitForFunction(
      () => document.querySelector('textarea[aria-label="消息"]')?.value === '重启客户端后继续编辑',
    )
    const project = page.getByRole('region', { name: 'demo 二号机' })
    const session = project.getByRole('button', { name: '示例会话', exact: true })
    await session.waitFor()
    await project.locator('.treeName').hover()
    await page.getByRole('tooltip').waitFor()
    assert.deepEqual((await read()).states, [])
    assert.ok(!(await restarted.evaluate(({ app }) => app.lastConnection)))
    await session.click()
    await page.getByText('已有回复', { exact: true }).waitFor()
    assert.equal(await page.getByLabel('消息', { exact: true }).inputValue(), '重载后继续写')
    assert.equal((await read()).states.length, 1)
    assert.equal((await read()).states[0].id, b.id)
    await restarted.evaluate(({ app }) => app.releaseConnection())
    await waitForDesktop(
      page,
      async () => (await window.desktop.read()).states[0].phase === 'online',
    )
    await page.locator('button[aria-label="发送"]:enabled').waitFor()
    assert.equal(await page.getByLabel('消息', { exact: true }).inputValue(), '重载后继续写')
    assert.ok(
      !(await restarted.evaluate(({ app }) =>
        app.requests.some((r) => r.path.endsWith('/prompt_async')),
      )),
    )
    console.log(
      '✓ Reopened existing and new conversation drafts across full app restarts with zero startup SSH connections when disabled',
    )
  } catch (error) {
    await restartedPage
      .screenshot({ path: path.join(output, 'restart-failure.png') })
      .catch(() => {})
    throw error
  } finally {
    await restarted
      .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
      .catch(() => {})
    await restarted.close()
  }
}
run()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
