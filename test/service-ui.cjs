'use strict'
const { waitForDesktop } = require('./navigation.cjs')

const assert = require('node:assert/strict')
const path = require('node:path')

module.exports = async function serviceUI({ app, page, button, input, output, send }) {
  const menu = page.getByRole('dialog', { name: 'OpenCode 服务' })
  const trigger = button('管理服务')
  const run = async (name) => {
    await trigger.click()
    await menu.getByRole('button', { name, exact: true }).click()
    await menu.waitFor({ state: 'hidden' })
  }
  const state = async () => (await page.evaluate(() => window.desktop.read())).state
  const online = async () => {
    await waitForDesktop(page, async () => (await window.desktop.read()).state.phase === 'online')
    await page.getByText('同步中', { exact: true }).waitFor({ state: 'hidden' })
    await page.waitForFunction(() => !document.querySelector('[aria-label="管理服务"]').disabled)
  }
  const calls = () => app.evaluate(({ app }) => app.stopCalls || [])
  await app.evaluate(({ app, dialog }) => {
    app.beforeServiceDialog = dialog.showMessageBox
    app.serviceAnswer = 0
    dialog.showMessageBox = async (_win, options) => {
      app.serviceQuestion = options
      return { response: app.serviceAnswer }
    }
  })
  const before = await state()
  await input.fill('服务操作前的草稿')
  await trigger.click()
  await menu.waitFor()
  await page.screenshot({
    path: path.join(output, 'service-menu.png'),
    scale: 'css',
    clip: { x: 0, y: 415, width: 260, height: 410 },
  })
  await menu.getByRole('button', { name: '停止服务' }).click()
  await online()
  const prompt = await app.evaluate(({ app }) => app.serviceQuestion)
  assert.match(prompt.detail, /test.example.*4096/)
  assert.equal(prompt.defaultId, 0)
  assert.deepEqual(await calls(), [])
  assert.equal(await input.inputValue(), '服务操作前的草稿')
  await app.evaluate(({ app }) => {
    app.serviceAnswer = 1
    app.testSkill = 'new-skill'
  })
  const skill = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/skill')
  await run('重新加载项目')
  await skill
  await page.getByText('项目已重新加载', { exact: true }).waitFor()
  assert.equal(await input.inputValue(), '服务操作前的草稿')
  await input.fill('/new')
  await page.getByText('技能 new-skill', { exact: true }).waitFor()
  assert.deepEqual(await calls(), [])
  await send('长任务')
  await button('停止生成').waitFor()
  await run('重新加载项目')
  await page.getByText(/有会话正在执行任务/).waitFor()
  await button('关闭提示').click()
  await input.fill('重启后不要自动发送')
  await input.press('Alt+Enter')
  await button('移出队列').waitFor()
  await input.fill('服务重启后保留')
  await run('重启服务')
  await online()
  assert.equal((await calls())[0].restart, true)
  assert.equal(await input.inputValue(), '服务重启后保留')
  await button('继续发送队列').waitFor()
  await button('停止生成').click()
  await button('移出队列').click()
  await input.fill('/after')
  await page.getByText('技能 after-start', { exact: true }).waitFor()
  await send('长任务')
  await button('停止生成').waitFor()
  await input.fill('核对结束后再发送')
  await input.press('Alt+Enter')
  await button('移出队列').waitFor()
  await input.fill('停止再启动也保留')
  const prior = await state()
  await app.evaluate(({ app }) => {
    app.stopGate = new Promise((resolve) => {
      app.releaseStop = resolve
    })
    app.stopError = 'OPENCODE_LOCAL_CHECK PORT_MISMATCH 4096 NONE 4100'
  })
  await run('停止服务')
  await page.getByText('正在核对远端服务…', { exact: true }).waitFor()
  assert.equal(await trigger.isDisabled(), true)
  assert.equal((await state()).route, prior.route)
  await app.evaluate(({ app }, { directory, sessionID }) => {
    app.setTodos(directory, sessionID, [], 'idle')
  }, prior.profile.workspace)
  await button('停止生成').waitFor({ state: 'hidden' })
  assert.equal(await button('加入队列').isDisabled(), true)
  assert.equal(await button('立即发送').isDisabled(), true)
  await input.press('Enter')
  assert.equal(await input.inputValue(), '停止再启动也保留')
  await button('设置').click()
  await button('主机').click()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  assert.equal(await settings.getByRole('button', { name: '断开连接' }).isDisabled(), true)
  assert.equal(await settings.getByRole('button', { name: '管理服务' }).isDisabled(), true)
  await button('关闭设置').click()
  assert.equal(await button('移出队列').isVisible(), true)
  await app.evaluate(({ app }) => {
    app.releaseStop()
    app.stopGate = null
  })
  await page.getByText(/4096.*4100.*未发送停止请求/).waitFor()
  await online()
  await page.getByText('收到：核对结束后再发送', { exact: true }).waitFor()
  await button('停止生成').waitFor({ state: 'hidden' })
  assert.equal((await state()).route, prior.route)
  assert.equal(await input.inputValue(), '停止再启动也保留')
  assert.equal(await button('发送').isEnabled(), true)
  await button('查看日志').click()
  const log = page.getByRole('dialog', { name: '连接日志', exact: true })
  await log.getByLabel('仅看错误').check()
  const failure = log.getByRole('listitem').filter({ hasText: 'STOP_PORT_MISMATCH' })
  await failure.getByText('在远端终端检查').click()
  assert.match(await failure.innerText(), /退出码 11/)
  assert.match(await failure.innerText(), /ss -ltnp 'sport = :4096'/)
  await page.screenshot({ path: path.join(output, 'connection-log-stop.png'), scale: 'css' })
  await page.keyboard.press('Escape')
  await log.waitFor({ state: 'hidden' })
  await button('关闭提示').click()
  await app.evaluate(({ app }) => {
    app.stopError = ''
    app.connectGate = new Promise((resolve) => {
      app.releaseReconnect = resolve
    })
    app.testDrop()
  })
  await page.getByText('连接中断，正在重新连接…').first().waitFor()
  await trigger.click()
  for (const name of ['启动服务', '重启服务', '停止服务'])
    assert.equal(await menu.getByRole('button', { name, exact: true }).isDisabled(), true)
  assert.equal(await menu.getByRole('button', { name: '取消连接' }).isEnabled(), true)
  await page.keyboard.press('Escape')
  await app.evaluate(({ app }) => {
    app.releaseReconnect()
    app.connectGate = null
  })
  await online()
  assert.equal(await input.inputValue(), '停止再启动也保留')
  await run('停止服务')
  await page.getByText('服务已停止', { exact: true }).waitFor()
  assert.equal((await state()).phase, 'stopped')
  assert.equal((await calls()).at(-1).restart, false)
  await page.screenshot({ path: path.join(output, 'service-stopped.png'), scale: 'css' })
  await app.evaluate(({ app }) => {
    app.healthTimeout = true
  })
  await run('启动服务')
  await page.getByRole('alert').filter({ hasText: '等了 30 秒' }).waitFor()
  assert.equal(await button('查看日志').isVisible(), true)
  assert.equal((await state()).phase, 'stopped')
  assert.equal(await input.inputValue(), '停止再启动也保留')
  await app.evaluate(({ app }) => {
    app.healthTimeout = false
  })
  await button('启动服务').click()
  await online()
  assert.equal(await input.inputValue(), '停止再启动也保留')
  assert.equal((await state()).id, before.id)
  const { profiles } = await page.evaluate(() => window.desktop.read())
  assert.equal(profiles[0].workspace.directory, prior.profile.workspace.directory)
  assert.equal(profiles[0].workspace.sessionID, prior.profile.workspace.sessionID)
  assert.ok(profiles[0].workspace.projects.includes('/work/other'))
  await app.evaluate(({ app }) => {
    app.stopped = true
    app.stopError = 'OPENCODE_LOCAL_CHECK PROCESS_CHANGED 4096 TERM'
  })
  await run('停止服务')
  await page.getByRole('alert').filter({ hasText: '停止结果未确认' }).waitFor()
  assert.equal((await state()).profile.stopPending, true)
  assert.equal(await button('重试').count(), 0)
  assert.equal(await page.getByText('服务已停止', { exact: true }).count(), 0)
  await app.evaluate(({ app }) => {
    app.stopError = ''
  })
  await button('启动服务').click()
  await online()
  assert.equal((await state()).profile.stopPending, undefined)
  assert.equal(await input.inputValue(), '停止再启动也保留')
  await input.fill('')
  await app.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = app.beforeServiceDialog
    app.testSkill = undefined
  })
  console.log(
    '✓ Kept the route on failed checks, locked controls during reconnect and recovered drafts after a failed start',
  )
}

module.exports.fromConnect = async ({ app, page, button, output }) => {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1 })
  })
  await page.getByLabel('服务未运行时自动启动').uncheck()
  await button('管理服务').click()
  const menu = page.getByRole('dialog', { name: 'OpenCode 服务' })
  await menu.waitFor()
  await page.screenshot({ path: path.join(output, 'service-connect.png'), scale: 'css' })
  await menu.getByRole('button', { name: '停止服务' }).click()
  await page.getByText('服务已停止', { exact: true }).waitFor()
  await button('管理服务').click()
  await menu.getByRole('button', { name: '启动服务' }).click()
  await waitForDesktop(page, async () => (await window.desktop.read()).state.phase === 'online')
  assert.equal(
    await page.evaluate(async () => (await window.desktop.read()).profiles[0].startService),
    false,
  )
  await button('断开连接').click()
  await button('编辑连接').waitFor()
  console.log('✓ Controlled a disconnected service without changing its auto-start preference')
}
