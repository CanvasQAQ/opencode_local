'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { setting, disconnect, waitForDesktop } = require('./navigation.cjs')
const { setTimeout: wait } = require('node:timers/promises')

module.exports = async function ({ app, page, button, input, send, visible, output, data }) {
  const read = () => page.evaluate(() => window.desktop.read())
  const choose = (host) => tree(host).locator('.treeName').click()
  const A = 'test.example',
    B = 'second.example'
  const tree = (host) => page.getByRole('region', { name: 'demo ' + host, exact: true })
  const session = (host) => tree(host).getByRole('button', { name: '示例会话', exact: true })
  const stats = (host) =>
    app.evaluate(({ app }, key) => app.fixtures.get(key).fixture.requests, host)
  async function until(check) {
    const end = Date.now() + 7000
    while (Date.now() < end) {
      if (await check()) return
      await wait(80)
    }
    assert.fail('Timed out: ' + check)
  }
  const route = async (name) => (await read()).states.find((s) => s.profile?.host === name)?.route
  const db = path.join(data, 'history-cache', 'history.sqlite')
  await until(() => fs.existsSync(db))
  assert.equal((await read()).cacheLimit, 256)
  const shot = (name) => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' })
  const picker = page.getByRole('dialog', { name: '添加项目' })
  const cancelPicker = async () => {
    await picker.waitFor()
    await page.keyboard.press('Escape')
    await picker.waitFor({ state: 'hidden' })
  }
  const addHost = async () => {
    await button('添加项目').click()
    await page.getByLabel('项目路径', { exact: true }).fill('/work/other')
    await button('添加主机').click()
    await page.getByRole('dialog', { name: '添加主机' }).waitFor()
  }
  const snapshots = async (name) =>
    (await stats(name)).filter((r) => r.path === '/session/ses_demo/message').length
  const before = await snapshots(A)
  await input.fill('一号草稿')
  const first = page.locator('.treeName')
  await first.hover()
  const tip = page.getByRole('tooltip')
  await tip.waitFor()
  assert.match(await tip.innerText(), /\/work\/demo.*\ntest\.example · OpenCode 4096/)
  await page.locator('.transcript').dispatchEvent('scroll')
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  assert.ok(await tip.isVisible())
  assert.ok((await tip.boundingBox()).x > (await page.locator('.sidebar').boundingBox()).width)
  await shot('project-tooltip')
  await page.locator('.projects').dispatchEvent('scroll')
  await tip.waitFor({ state: 'hidden' })
  await page.mouse.move(300, 100)
  await first.hover()
  await tip.waitFor()
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  await first.click({ button: 'right' })
  await button('复制路径').waitFor()
  await page.keyboard.press('Escape')
  await first.press('Shift+F10')
  await button('在终端中打开').click()
  const connection = page.waitForEvent('websocket')
  await button('新建终端').click()
  const socket = await connection
  await page.waitForFunction(() =>
    document.querySelector('.xterm-rows')?.textContent.includes('Fixture terminal'),
  )
  await addHost()
  await shot('add-host')
  await page.keyboard.press('Escape')
  assert.equal(await page.getByLabel('项目路径', { exact: true }).inputValue(), '/work/other')
  await cancelPicker()
  assert.ok(await button('切换终端').isVisible())
  assert.equal(socket.isClosed(), false)
  await button('结束终端').click()
  await button('结束').click()
  await button('关闭面板').click()
  await app.evaluate(({ app }) => {
    app.connectGate = new Promise((resolve) => {
      app.releaseCanceled = resolve
    })
  })
  await addHost()
  await page.getByLabel('SSH 主机').fill('unavailable.example')
  await button('连接').click()
  await button('取消').waitFor()
  await until(async () => (await read()).states.some((s) => s.phase === 'connecting'))
  await page.keyboard.press('Escape')
  await cancelPicker()
  await until(async () => (await read()).states.length === 1)
  await addHost()
  await app.evaluate(({ app }) => app.releaseCanceled())
  await page.getByLabel('SSH 主机').fill('unavailable.example')
  await button('连接').click()
  await visible('测试主机不可用')
  await button('返回工作区').click()
  await cancelPicker()
  assert.equal(await input.inputValue(), '一号草稿')
  await addHost()
  await page.getByLabel('SSH 主机').fill(B)
  await button('连接').click()
  await picker.waitFor()
  assert.match(await picker.locator('option:checked').innerText(), /second\.example/)
  await shot('project-picker')
  await page.getByLabel('项目路径', { exact: true }).fill('/work/demo')
  await button('打开此目录').click()
  await session(B).click()
  await visible('已有回复')
  assert.equal(await input.inputValue(), '')
  await send('仅二号可见')
  await visible('收到：仅二号可见')
  await button('停止生成').waitFor({ state: 'hidden' })
  await input.fill('二号草稿')
  const oldRoute = await route(A)
  const otherRoute = await route(B)
  assert.notEqual(otherRoute, oldRoute)
  assert.equal((await read()).resumeHosts.length, 2)
  assert.equal(
    (await stats(A)).some((r) => r.path.endsWith('/prompt_async')),
    false,
  )
  for (const name of [A, B]) {
    const logs = await stats(name)
    assert.equal(logs.filter((r) => r.path === '/global/event').length, 1)
    assert.ok(logs.every((r) => !r.url.includes('__oc')))
  }
  await shot('host-switch')
  await button('添加项目').click()
  const machine = picker.getByRole('combobox', { name: '主机' })
  const pathField = picker.getByLabel('项目路径', { exact: true })
  await pathField.fill('/work/second')
  await machine.selectOption({ index: 0 })
  await pathField.fill('/work/first')
  await machine.selectOption({ index: 1 })
  assert.equal(await pathField.inputValue(), '/work/second')
  await cancelPicker()
  await choose(A)
  assert.equal(await input.inputValue(), '一号草稿')
  await button('切换侧栏').click()
  assert.equal(await page.locator('.sidebar').count(), 0)
  assert.match(await page.locator('.crumb').innerText(), /test\.example/)
  await page.keyboard.press('Control+k')
  await choose(B)
  assert.equal(await input.inputValue(), '二号草稿')
  await button('切换侧栏').click()
  await shot('compact-host')
  await page.keyboard.press('Control+k')
  const searchBox = page.getByLabel('搜索会话', { exact: true })
  await searchBox.fill('test.example demo 示例')
  await session(A).waitFor()
  assert.equal(await session(B).count(), 0)
  await searchBox.press('ArrowDown')
  assert.ok(await session(A).evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await visible('已有回复')
  assert.equal(await searchBox.inputValue(), '')
  assert.equal(await input.inputValue(), '一号草稿')
  assert.equal(await page.getByText('收到：仅二号可见', { exact: true }).count(), 0)
  assert.equal(await snapshots(A), before)
  console.log(
    '✓ Preserved hot pages, drafts and same-ID sessions on two distinct hosts after a failed connection',
  )
  await input.fill('')
  await send('请求审批')
  await button('允许一次').waitFor()
  await session(B).click()
  await button('待处理 1').waitFor()
  await button('待处理 1').click()
  await session(B).waitFor({ state: 'hidden' })
  await session(A).waitFor()
  await button('待处理 1').click()
  await page.screenshot({ path: path.join(output, 'multi-host.png'), scale: 'css' })
  await until(() => app.evaluate(({ app }) => app.lastNotification?.body.includes('等待权限确认')))
  await app.evaluate(({ app }) => app.lastNotification.emit('click'))
  await button('允许一次').click()
  await visible('收到：once')
  await button('停止生成').waitFor({ state: 'hidden' })
  assert.equal((await stats(A)).filter((r) => r.path.endsWith('/reply')).length, 1)
  assert.equal((await stats(B)).filter((r) => r.path.endsWith('/reply')).length, 0)
  await send('长任务')
  await button('停止生成').waitFor()
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="消息"]').value)
  await input.fill('仅一号队列')
  await input.press('Alt+Enter')
  await button('移出队列').waitFor()
  await choose(B)
  await button('运行中 1').waitFor()
  await app.evaluate(
    ({ app }, key) => app.fixtures.get(key).fixture.setTodos('/work/demo', 'ses_demo', [], 'idle'),
    A,
  )
  await until(async () => (await stats(A)).some((r) => r.body.parts?.[0]?.text === '仅一号队列'))
  await button('未读 1').waitFor()
  await until(() =>
    app.evaluate(({ app }) => app.lastNotification?.body.includes('本轮对话已完成')),
  )
  assert.ok(!(await stats(B)).some((r) => r.body.parts?.[0]?.text === '仅一号队列'))
  await app.evaluate(({ app }) => app.lastNotification.emit('click'))
  await visible('收到：仅一号队列')
  await button('未读 1').waitFor({ state: 'hidden' })
  console.log(
    '✓ Routed approval clicks, background queue delivery, completion and unread state to the right host',
  )

  const count = async (name) =>
    (await stats(name)).filter((r) => r.path.endsWith('/prompt_async')).length
  const original = await count(B)
  await button('会话操作').click()
  await button('交接到其他主机').click()
  const text = page.getByLabel('交接内容')
  assert.match(await text.inputValue(), /仅一号队列/)
  await page.getByLabel('目标会话').selectOption('ses_demo')
  await text.fill('这是一份交接记录')
  await page.screenshot({ path: path.join(output, 'handoff.png'), scale: 'css' })
  await button('写入草稿').click()
  assert.equal(await input.inputValue(), '二号草稿\n\n这是一份交接记录')
  assert.equal(await count(B), original)
  await input.fill('')
  await app.evaluate(({ app }, key) => app.fixtures.get(key).drop(), A)
  await until(async () => !(await route(A)))
  assert.equal(await route(B), otherRoute)
  const probe = (url) => page.evaluate(async (path) => (await fetch(path)).status, url)
  assert.equal(await probe('/api/path?__oc=' + oldRoute), 503)
  assert.equal(await probe('/api/path'), 503)
  assert.equal(await probe('/api/path?__oc=' + otherRoute + '&__oc=' + oldRoute), 503)
  await send('连接独立')
  await visible('收到：连接独立')
  await until(async () => !!(await route(A)))
  assert.notEqual(await route(A), oldRoute)
  assert.equal(await probe('/api/path?__oc=' + oldRoute), 503)
  assert.equal(
    await page.locator('[aria-current=page]').getAttribute('title'),
    '示例会话\nses_demo',
  )
  await button('停止生成').waitFor({ state: 'hidden' })
  console.log(
    '✓ Reviewed and appended a cross-host draft, rejected stale routes and kept the second host usable during reconnect',
  )
  const long = await app.evaluate(
    ({ app }, key) => app.fixtures.get(key).fixture.longHistory(1000),
    B,
  )
  const requests = async () =>
    (await stats(B)).filter((r) => r.path === '/session/' + long + '/message')
  await button('长记录').click()
  await visible('第 1000 条消息')
  await page.waitForFunction(() => document.querySelector('.transcript').scrollTop > 1000)
  assert.equal((await requests()).length, 1)
  assert.equal(await page.locator('.transcript article').count(), 75)
  const chat = page.locator('.transcript')
  const top = () => chat.evaluate((el) => el.scrollTop)
  await chat.evaluate((el) => {
    el.scrollTop = 80
  })
  await until(async () => (await requests()).length === 2)
  await until(async () => (await top()) > 1000)
  await page.waitForTimeout(160)
  const originalTop = await top()
  assert.ok((await page.locator('.transcript article').count()) < 175)
  await session(B).click()
  await visible('收到：连接独立')
  await button('长记录').click()
  await visible('第 926 条消息')
  assert.ok(Math.abs(originalTop - (await top())) < 10)
  assert.equal((await requests()).length, 2)
  await session(B).click()
  await visible('收到：连接独立')
  console.log(
    '✓ Loaded 75 of 1,000 messages, expanded on upward scroll and restored the warm scroll position without a third request',
  )
  await page.keyboard.press('Control+Comma')
  await button('本地数据').waitFor()
  assert.equal(await page.locator('.settingsButton .dot').count(), 0)
  await shot('settings')
  await button('本地数据').click()
  const limit = page.getByLabel('本地缓存')
  assert.equal(await limit.inputValue(), '256')
  await limit.selectOption('64')
  await until(() => fs.existsSync(db))
  await button('关闭设置').click()
  const search = (term) =>
    page.evaluate((term) => window.desktop.cache({ action: 'search', term }), term)
  await until(async () => (await search('连接独立')).length === 1)
  await until(async () => (await search('仅一号队列')).length === 1)
  await choose(A)
  await visible('收到：仅一号队列')
  await disconnect(button)
  await waitForDesktop(page, async () => (await window.desktop.read()).states.length === 1)
  await visible('收到：仅一号队列')
  await choose(B)
  await visible('收到：连接独立')
  assert.equal(await route(B), otherRoute)
  await app.evaluate(({ app }) => {
    app.connectGate = new Promise((resolve) => {
      app.releaseRecent = resolve
    })
  })
  await session(A).click()
  await shot('recent-host')
  await visible('收到：仅一号队列')
  assert.equal(await button('发送').isDisabled(), true)
  await choose(B)
  await visible('收到：连接独立')
  await app.evaluate(({ app }) => app.releaseRecent())
  await until(async () => !!(await route(A)))
  const activeID = (await read()).profiles.find((p) => p.host === B).id
  await until(async () => (await read()).lastHost === activeID)
  assert.match(await page.locator('.crumb').innerText(), /second.example/)
  await choose(A)
  console.log(
    '✓ Switched away from a slow SSH reopen after reading the local preview, without losing focus',
  )
  // Reopening starts a fresh fixture with its own remote history. Wait until
  // that snapshot has replaced the offline preview before sending.
  await visible('已有回复')
  await input.fill('恢复连接后的消息')
  await page.waitForFunction(() => document.querySelector('[aria-label="发送"]:enabled'))
  assert.match(await page.locator('.crumb').innerText(), /test.example/)
  assert.ok(await route(A))
  assert.notEqual(await route(A), oldRoute)
  assert.equal(await route(B), otherRoute)
  await input.press('Enter')
  await visible('收到：恢复连接后的消息')
  await button('停止生成').waitFor({ state: 'hidden' })
  await until(async () => (await search('恢复连接后的消息')).length === 1)
  assert.equal((await search('仅一号队列')).length, 0)
  await disconnect(button)
  await choose(B)
  await visible('收到：连接独立')
  await disconnect(button)
  await until(async () => (await read()).states.length === 0)
  await setting(button, '本地数据')
  await page.getByLabel('搜索本地记录').fill('恢复连接后的消息')
  const link = page.locator('.localLink')
  await until(async () => (await link.count()) === 1)
  assert.match(await link.innerText(), /test\.example/)
  await link.click()
  await visible('收到：恢复连接后的消息')
  assert.equal(await button('打开会话').count(), 1)
  assert.equal(
    await page.locator('.settingsPane').getByText('收到：连接独立', { exact: true }).count(),
    0,
  )
  await page.screenshot({ path: path.join(output, 'offline-history.png'), scale: 'css' })
  await button('返回记录列表').click()
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await button('清空本地记录').click()
  await until(async () => (await search('')).length === 0)
  await limit.selectOption('0')
  await until(() => !fs.existsSync(db))
  assert.equal((await read()).cacheLimit, 0)
  await button('关闭设置').click()
  await page.reload()
  await button('设置').waitFor()
  assert.equal((await read()).states.length, 0)
  await setting(button, '本地数据')
  assert.equal(await limit.inputValue(), '0')
  assert.equal(fs.existsSync(db), false)
  console.log(
    '✓ Default SQLite cache, offline full-text search and reading, per-host isolation, clearing and disabling',
  )
}
