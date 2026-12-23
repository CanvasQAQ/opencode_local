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
  await input.fill('停止再启动也保留')
  await app.evaluate(({ app }) => {
    app.stopError = '无法确认服务进程'
  })
  await run('停止服务')
  await page.getByText('无法确认服务进程').waitFor()
  await online()
  await button('关闭提示').click()
  await app.evaluate(({ app }) => {
    app.stopError = ''
    app.testDrop()
  })
  await page.getByText('连接中断，正在重新连接…').first().waitFor()
  await run('停止服务')
  await page.getByText('服务已停止', { exact: true }).waitFor()
  // Outlast the first automatic reconnect timer.
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.equal((await state()).phase, 'stopped')
  assert.equal((await calls()).at(-1).restart, false)
  await page.screenshot({ path: path.join(output, 'service-stopped.png'), scale: 'css' })
  await run('启动服务')
  await online()
  assert.equal(await input.inputValue(), '停止再启动也保留')
  assert.equal((await state()).id, before.id)
  const { profiles } = await page.evaluate(() => window.desktop.read())
  assert.ok(profiles[0].workspace.projects.includes('/work/other'))
  await input.fill('')
  await app.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = app.beforeServiceDialog
    app.testSkill = undefined
  })
  console.log(
    '✓ Reloaded skills, restarted, stopped during reconnect and resumed with drafts and queues intact',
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
