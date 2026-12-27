'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

function activate(api) {
  let event,
    blocked = false,
    completed = false
  api.events.on('permission.requested', async (p) => {
    event = p
    try {
      await api.permissions.reply(p.id, 'once')
    } catch {
      blocked = true
    }
    await api.notifications.send({ title: blocked ? '等待人工选择' : '未拦截后台请求' })
  })
  api.events.on('session.idle', () => {
    completed = true
  })
  api.commands.register('inspect', async ({ permission }) => {
    const pending = await api.permissions.list()
    await api.ui.show({
      title: '审批详情',
      view: 'page',
      text:
        blocked && event?.id === permission?.id && pending.some((p) => p.id === event.id)
          ? '请求一致'
          : '请求已变化',
      actions: [{ title: '提交拒绝', command: 'respond' }],
    })
  })
  api.commands.register('respond', async () => {
    await api.permissions.reply(event.id, 'reject')
  })
  api.commands.register('overview', async () => {
    await api.ui.show({ title: '任务概览', view: 'page', text: '当前项目' })
  })
  api.commands.register('status', async () => {
    await api.ui.show({ title: '任务状态', view: 'sidebar', text: completed ? '已结束' : '处理中' })
  })
}

module.exports = async function checkPluginEvents({ app, page, button, data, send }) {
  const directory = fs.mkdtempSync(path.join(data, 'events-'))
  const manifest = {
    api: 2,
    id: 'events-check',
    name: '事件测试',
    version: '1.0.0',
    permissions: [
      'events',
      'session.read',
      'permission.read',
      'permission.reply',
      'notification.send',
    ],
    commands: [
      { id: 'inspect', title: '核对请求', menu: ['permission.actions'] },
      { id: 'respond', title: '拒绝请求', menu: ['permission.actions'] },
      { id: 'overview', title: '打开任务概览', menu: ['page'] },
      { id: 'status', title: '查看任务状态', menu: ['sidebar.panel'] },
    ],
  }
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  fs.writeFileSync(path.join(directory, 'index.js'), activate.toString())
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    dialog.showMessageBox = async () => ({ response: 1 })
  }, directory)
  await setting(button, '插件管理')
  await button('从目录加载').click()
  await page.getByRole('group', { name: '事件测试' }).waitFor()
  await button('关闭设置').click()
  await button('打开任务概览').click()
  await page.getByRole('dialog', { name: '任务概览' }).getByText('当前项目').waitFor()
  await page.keyboard.press('Escape')
  await button('查看任务状态').click()
  const status = page.getByRole('region', { name: '任务状态' })
  await status.waitFor()
  await button('关闭插件视图').click()
  const requests = []
  const collect = (r) => {
    if (r.url().includes('/permission/') && r.method() === 'POST') requests.push(r.postDataJSON())
  }
  page.on('request', collect)
  await page.evaluate(() => {
    window.originalConfirm = window.confirm
    window.approvalPrompts = []
    window.confirm = (text) => window.approvalPrompts.push(text) > 1
  })
  try {
    await send('查询命令')
    await page.getByText('等待人工选择', { exact: false }).first().waitFor()
    const sessionID = await page
      .locator('.sessionLink[aria-current="page"]')
      .getAttribute('data-session-id')
    await page.locator('button.newChat').click()
    await button('会话引擎').click()
    await page.getByRole('option', { name: 'Cursor', exact: true }).click()
    assert.equal(await button('查看任务状态').count(), 0)
    await page.locator('.sessionLink[data-session-id="' + sessionID + '"]').click()
    await button('审批插件').click()
    await button('核对请求').click()
    const details = page.getByRole('dialog', { name: '审批详情' })
    await details.getByText('请求一致').waitFor()
    await button('提交拒绝').click()
    await page.waitForFunction(() => window.approvalPrompts.length === 1)
    assert.deepEqual(requests, [])
    await button('提交拒绝').click()
    await page.waitForFunction(() => window.approvalPrompts.length === 2)
    assert.match(await page.evaluate(() => window.approvalPrompts[1]), /事件测试.*拒绝/)
    await page.keyboard.press('Escape')
    await button('停止生成').waitFor({ state: 'hidden' })
    assert.deepEqual(requests, [{ reply: 'reject' }])
    await button('查看任务状态').click()
    await status.getByText('已结束').waitFor()
    await button('关闭插件视图').click()
  } finally {
    page.off('request', collect)
    await page.evaluate(() => {
      window.confirm = window.originalConfirm
      delete window.originalConfirm
      delete window.approvalPrompts
    })
  }
  await setting(button, '插件管理')
  await button('卸载插件').click()
  await button('确认卸载').click()
  await page.getByText('尚未安装插件', { exact: true }).waitFor()
  await button('关闭设置').click()
  console.log(
    '✓ Worker events, sidebar, approval menu, page actions and confirmation before a manual reply',
  )
}
