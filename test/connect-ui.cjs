'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { productName } = require('../package.json')
const { setting, waitForDesktop, checkTitleBar } = require('./navigation.cjs')

module.exports = async function checkConnect({ app, page, button: find, output }) {
  const button = (name) =>
    ['连接', '管理服务'].includes(name)
      ? page.locator('.con-form').getByRole('button', { name, exact: true })
      : find(name)
  const settings = button('高级设置')
  const field = (name) => page.getByLabel(name, { exact: true })
  const host = field('SSH 主机')
  const prefix = field('启动前缀')
  const sshPort = field('SSH 端口')
  const port = field('OpenCode 端口')
  const autoStart = field('服务未运行时自动启动')
  const read = () => page.evaluate(() => window.desktop.read())
  const last = () => app.evaluate(({ app }) => app.lastConnection)
  const capture = (name) =>
    page.screenshot({
      path: path.join(output, name + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  await setting(button, '主机')
  await capture('host-settings')
  await button('编辑连接').click()
  assert.equal(await prefix.inputValue(), 'fixture-prefix')
  assert.equal(await prefix.evaluate((el) => el.type), 'text')
  assert.equal(await port.inputValue(), '4096')
  assert.equal(await sshPort.inputValue(), '')
  assert.equal(await autoStart.isChecked(), true)
  for (const label of ['服务用户名', '服务密码']) assert.equal(await field(label).count(), 0)
  await require('./service-ui.cjs').fromConnect({ app, page, button, output })
  await button('添加主机').click()
  assert.equal(await host.inputValue(), '')
  assert.equal(await host.getAttribute('data-slot'), 'input')
  assert.equal(await host.evaluate((el) => getComputedStyle(el).height), '36px')
  assert.notEqual(await host.evaluate((el) => getComputedStyle(el).boxShadow), 'none')
  assert.equal(await page.locator('.con-form input:visible').count(), 1)
  assert.equal(await button('连接').isDisabled(), true)
  await capture('connection')
  await host.fill('dev-alias')
  await button('管理服务').click()
  assert.equal(await button('停止服务').isDisabled(), true)
  assert.equal(await button('重启服务').isDisabled(), true)
  await page.keyboard.press('Escape')
  await app.evaluate(({ app }) => {
    app.testServicePort = 52192
  })
  await host.press('Enter')
  const connected = button('断开连接')
  await connected.waitFor()
  const request = await last()
  assert.equal(request.host, 'dev-alias')
  assert.equal(request.user, '')
  assert.equal(request.autoPort, true)
  assert.equal(request.sshPort, undefined)
  assert.equal(request.prefix, '')
  assert.equal(request.startService, true)
  const profile = (await read()).profiles[0]
  assert.equal(profile.port, 52192)
  assert.equal(profile.autoPort, true)
  const current = page.locator('.savedHost[aria-label^="dev-alias "]')
  assert.match(await current.getAttribute('aria-label'), /52192（自动）/)
  await app.evaluate(({ app, dialog }) => {
    app.previousDialog = dialog.showMessageBox
    app.switchAnswer = 0
    dialog.showMessageBox = async (_win, options) => {
      app.switchQuestion = options
      return { response: app.switchAnswer }
    }
    app.testServicePort = 52201
    app.testDrop()
  })
  await current
    .getByRole('alert')
    .filter({ hasText: /52192.*52201/ })
    .waitFor()
  assert.equal((await read()).state.phase, 'offline')
  assert.equal((await read()).profiles[0].port, 52192)
  assert.equal(await app.evaluate(({ app }) => !!app.switchQuestion), false)
  await button('重试').click()
  await current
    .getByRole('alert')
    .filter({ hasText: /已取消切换.*52192/ })
    .waitFor()
  const question = await app.evaluate(({ app }) => app.switchQuestion)
  assert.equal(question.defaultId, 0)
  assert.match(question.detail, /52192.*52201/)
  assert.equal((await read()).profiles[0].port, 52192)
  await app.evaluate(({ app }) => {
    app.switchAnswer = 1
  })
  await button('重试').click()
  await page.locator('.savedHost[aria-label*="52201"] .dot[data-phase="online"]').waitFor()
  await app.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = app.previousDialog
  })
  assert.equal((await read()).state.profile.port, 52201)
  assert.equal((await last()).port, 52192)
  assert.equal((await read()).profiles[0].id, profile.id)
  await connected.click()
  await button('编辑连接').click()
  assert.equal(await port.inputValue(), '')
  assert.match(await port.getAttribute('placeholder'), /52201/)
  assert.equal(await autoStart.isChecked(), true)
  assert.equal(await field('允许启动时自动连接').isChecked(), true)
  const themeColor = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())
  assert.equal(await themeColor(), '#ffffff')
  await button('返回工作区').click()
  await button('关闭设置').click()
  await button('个人菜单').press('Enter')
  await button('设置').press('Enter')
  await button('本地数据').waitFor()
  await button('插件管理').waitFor()
  await page.keyboard.press('Escape')
  await button('本地数据').waitFor({ state: 'hidden' })
  const editDev = async () => {
    await setting(button, '主机')
    await page.locator('.savedHost[aria-label^="dev-alias "] .hostDetails').click()
    await button('编辑连接').click()
  }
  await setting(button, '深色')
  await page.waitForSelector('html[data-theme="dark"]')
  assert.equal(await themeColor(), '#1d1d1f')
  await editDev()
  await capture('connection-dark')
  assert.equal(await host.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(38, 38, 40)')
  assert.equal(await host.inputValue(), 'dev-alias')
  await button('返回工作区').click()
  await button('关闭设置').click()
  await setting(button, '浅色')
  await editDev()
  await page.waitForSelector('html[data-theme="light"]')
  await field('SSH 用户名').fill('alice')
  assert.equal(await port.getAttribute('placeholder'), '自动')
  await sshPort.fill('65536')
  await settings.click()
  assert.equal(await sshPort.evaluate((el) => !el.validity.valid), true)
  await sshPort.fill('2202')
  await port.fill('4888')
  await prefix.fill('my-launcher')
  await autoStart.uncheck()
  await settings.click()
  const diagnostics = page.getByRole('dialog', { name: '连接排障', exact: true })
  const test = page.locator('.con-form').getByRole('button', { name: '连接排障' })
  await app.evaluate(({ app }) => {
    app.holdDiagnostic = true
  })
  await test.click()
  await diagnostics.getByText('核对 SSH 登录环境').waitFor()
  await diagnostics.getByRole('button', { name: '取消测试' }).click()
  await diagnostics.getByText(/已取消诊断/).waitFor()
  await app.evaluate(({ app }) => {
    app.holdDiagnostic = false
  })
  await diagnostics.getByRole('button', { name: '重新测试' }).click()
  await diagnostics.getByText(/隧道和远端直查均返回 HTTP 401/).waitFor()
  const testRequest = await app.evaluate(({ app }) => app.lastDiagnostic)
  assert.equal(testRequest.user, 'alice')
  assert.equal(testRequest.port, 4888)
  assert.equal(testRequest.sshPort, 2202)
  assert.equal(testRequest.startService, false)
  assert.equal((await read()).profiles.length, 2)
  assert.equal(await diagnostics.getByRole('listitem').count(), 9)
  assert.match(await diagnostics.innerText(), /PID 1438/)
  await capture('connection-test')
  await diagnostics.getByText('查看报告原文').click()
  const original = await diagnostics.getByLabel('报告原文').innerText()
  require('node:fs').writeFileSync(path.join(output, 'connection-test-example.txt'), original)
  assert.match(original, /sameUser=false/)
  assert.match(original, /GET \/global\/health.*status=401.*scheme=Basic/)
  assert.doesNotMatch(original, /alice|my-launcher|dev-alias|test\.example/)
  await capture('connection-test-text')
  await page.evaluate(() => {
    window.originalCopy = navigator.clipboard.writeText
    navigator.clipboard.writeText = async (text) => (window.savedReport = text)
  })
  try {
    await diagnostics.getByRole('button', { name: '复制排障报告' }).click()
    await diagnostics.getByText('已复制').waitFor()
    assert.equal(await page.evaluate(() => window.savedReport), original)
  } finally {
    await page.evaluate(() => {
      navigator.clipboard.writeText = window.originalCopy
      delete window.originalCopy
      delete window.savedReport
    })
  }
  await page.keyboard.press('Escape')
  await diagnostics.waitFor({ state: 'hidden' })
  assert.equal(await host.inputValue(), 'dev-alias')
  await app.evaluate(({ app }) => {
    delete app.testServicePort
    app.healthTimeout = true
  })
  await button('连接').click()
  await page.getByRole('alert').filter({ hasText: '等了 30 秒' }).waitFor()
  await button('查看日志').click()
  const log = page.getByRole('dialog', { name: '连接日志', exact: true })
  await log.getByText('HEALTH_TIMEOUT').waitFor()
  await log.getByRole('button', { name: '连接排障' }).click()
  await diagnostics.getByText('查看报告原文').click()
  assert.match(await diagnostics.getByLabel('报告原文').innerText(), /HEALTH_TIMEOUT/)
  await diagnostics.getByRole('button', { name: '关闭排障' }).click()
  assert.match(await log.innerText(), /连接等待时间/)
  await log.getByText('在远端终端检查').click()
  await capture('connection-log')
  await page.evaluate(() => {
    window.restoreClipboard = navigator.clipboard.writeText
    navigator.clipboard.writeText = async (text) => (window.copiedLog = text)
  })
  await log.getByRole('button', { name: '复制检查命令' }).click()
  const command = await page.evaluate(() => window.copiedLog)
  assert.match(command, /^curl .*--max-time 30 .*http:\/\/127\.0\.0\.1:4888\/global\/health$/)
  await page.evaluate(() => {
    navigator.clipboard.writeText = window.restoreClipboard
    delete window.restoreClipboard
    delete window.copiedLog
  })
  await page.keyboard.press('Escape')
  await log.waitFor({ state: 'hidden' })
  await app.evaluate(({ app }) => {
    app.healthTimeout = false
    app.stopped = true
  })
  await button('连接').click()
  await page.getByRole('alert').filter({ hasText: '服务尚未启动' }).waitFor()
  await capture('connection-failed')
  await button('查看日志').click()
  await log.getByText('SERVICE_UNAVAILABLE').waitFor()
  assert.match(await log.innerText(), /健康检查.*SSH 2202.*OpenCode 4888/)
  assert.doesNotMatch(
    await log.getByRole('list').innerText(),
    /test\.example|my-launcher|alice|dev-alias/,
  )
  await capture('connection-log-stopped')
  await log.getByLabel('仅看错误').check()
  assert.equal(await log.getByRole('listitem').count(), 1)
  await page.evaluate(() => {
    window.restoreClipboard = navigator.clipboard.writeText
    navigator.clipboard.writeText = async (text) => (window.copiedLog = text)
  })
  try {
    await log.getByLabel('筛选主机').selectOption('')
    await log.getByLabel('仅看错误').uncheck()
    await log.getByRole('button', { name: '复制日志' }).click()
    await log.getByText('已复制').waitFor()
    const result = await page.evaluate(() => window.copiedLog)
    assert.match(result, /SERVICE_UNAVAILABLE.*服务尚未启动/)
    assert.match(result, /GET \/global\/health.*30 秒.*HEALTH_TIMEOUT.*连接等待时间/)
    assert.match(result, /自动重连/)
    assert.doesNotMatch(result, /test\.example|my-launcher|alice|dev-alias|fixture-prefix|\/work\//)
  } finally {
    await page.evaluate(() => {
      navigator.clipboard.writeText = window.restoreClipboard
      delete window.restoreClipboard
      delete window.copiedLog
    })
  }
  await page.keyboard.press('Escape')
  await log.waitFor({ state: 'hidden' })
  assert.equal(await host.inputValue(), 'dev-alias')
  await page.getByRole('alert').filter({ hasText: '服务尚未启动' }).waitFor()
  assert.equal((await read()).profiles.length, 2)
  await settings.click()
  assert.equal(await prefix.inputValue(), 'my-launcher')
  await autoStart.check()
  await button('连接').click()
  await connected.waitFor()
  const manual = await last()
  assert.equal(manual.user, 'alice')
  assert.equal(manual.sshPort, 2202)
  assert.equal(manual.port, 4888)
  assert.equal(manual.autoPort, false)
  assert.match(
    await page.locator('.savedHost[aria-label^="alice@dev-alias"]').getAttribute('aria-label'),
    /4888（固定）/,
  )
  await connected.click()
  await button('编辑连接').click()
  assert.equal(await sshPort.inputValue(), '2202')
  assert.equal(await port.inputValue(), '4888')
  assert.equal(await prefix.inputValue(), 'my-launcher')
  assert.equal((await read()).profiles[1].port, 52201)
  await button('管理服务').click()
  await button('停止服务').click()
  await page.getByText('服务已停止', { exact: true }).waitFor()
  assert.equal((await read()).profiles[0].stopped, true)
  await page.reload()
  await setting(button, '主机')
  await page.locator('.savedHost[aria-label^="alice@dev-alias"] .hostDetails').click()
  await page.getByText('已停止', { exact: true }).waitFor()
  assert.equal((await read()).state.phase, 'idle')
  await button('启动服务').click()
  await connected.waitFor()
  await waitForDesktop(page, async () => !(await window.desktop.read()).profiles[0].stopped)
  await connected.click()
  await button('移除主机').waitFor()
  await page.evaluate(() => {
    window.confirm = () => false
  })
  await button('移除主机').click()
  assert.equal((await read()).profiles.length, 3)
  await page.evaluate(() => {
    window.confirm = () => true
  })
  for (const count of [2, 1, 0]) {
    await button('移除主机').click()
    await waitForDesktop(
      page,
      async (n) => (await window.desktop.read()).profiles.length === n,
      count,
    )
    if (count) await page.locator('.savedHost .hostDetails').first().click()
  }
  const titleBar = page.locator('header.titleBar')
  const brand = titleBar.locator('.titleBrand')
  await host.waitFor()
  await checkTitleBar(titleBar)
  assert.equal((await brand.innerText()).trim(), productName)
  await brand.locator('img').evaluate((mark) => mark.decode())
  await capture('first-start')
  await settings.click()
  await page.locator('.con-page').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await checkTitleBar(titleBar)
  await settings.click()
  await host.fill('first.example')
  await host.press('Enter')
  await page.getByRole('dialog', { name: '添加项目' }).waitFor()
  assert.match(await page.locator('.picker option:checked').innerText(), /first\.example/)
  await page.keyboard.press('Escape')
  await page.getByText('打开远程项目').waitFor()
  await checkTitleBar(titleBar)
  assert.ok(await brand.isVisible())
  const picker = page.getByRole('dialog', { name: '添加项目' })
  await button('新建会话').click()
  await picker.waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+n')
  await picker.waitFor()
  await picker.getByLabel('项目路径', { exact: true }).fill('/work/first')
  await button('打开此目录').click()
  await button('会话引擎').waitFor()
  assert.equal(await button('会话主机').innerText(), 'first.example')
  assert.equal(await button('会话项目').getAttribute('value'), '/work/first')
  console.log(
    '✓ Host-only connection, automatic port recovery, manual settings and history isolation',
  )
}
