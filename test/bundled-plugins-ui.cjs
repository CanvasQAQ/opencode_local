'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

module.exports = async function checkBundledPlugins({ app, page, button, output }) {
  const manager = page.getByRole('region', { name: '插件管理', exact: true })
  const row = (name) => manager.getByRole('group', { name, exact: true })
  const approval = row('快速批准')
  const summary = row('会话速览')
  const shield = button('自动批准设置')
  assert.equal(await shield.count(), 0)
  await setting(button, '插件管理')
  await manager.waitFor()
  assert.equal(
    await manager.getByRole('group').count(),
    3,
    'Build with BUNDLED_PLUGINS=auto-approval,session-summary,context-images',
  )
  const images = row('上下文图片限制')
  await images.waitFor()
  for (const plugin of [approval, summary]) {
    await plugin.getByRole('switch', { checked: false }).waitFor()
  }
  await approval.getByRole('button', { name: '插件详情' }).click()
  await approval.getByText('permission-review · 预装', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'bundled-plugins.png'), scale: 'css' })
  await images.getByRole('button', { name: '管理服务端' }).click()
  await images.getByRole('button', { name: '检测' }).click()
  await images.getByText('未安装', { exact: true }).waitFor()
  await manager.getByRole('tab', { name: '客户端' }).click()

  await app.evaluate(({ app, dialog }) => {
    app.pluginPrompts = 0
    dialog.showMessageBox = async () => ({ response: app.pluginPrompts++ === 0 ? 0 : 1 })
  })
  await approval.getByRole('switch').click()
  await approval.getByRole('switch', { checked: false, disabled: false }).waitFor()
  for (const plugin of [approval, summary]) {
    await plugin.getByRole('switch').click()
    await plugin.getByRole('switch', { checked: true, disabled: false }).waitFor()
  }
  assert.equal(await app.evaluate(({ app }) => app.pluginPrompts), 3)
  await button('关闭设置').click()
  assert.equal(await shield.getAttribute('data-enabled'), 'false')
  await page.locator('article.assistant').last().click({ button: 'right' })
  await button('消息字数').click()
  const count = page.getByRole('dialog', { name: '消息字数' })
  await count.getByText(/个字符/).waitFor()
  await page.keyboard.press('Escape')
  await count.waitFor({ state: 'hidden' })

  await setting(button, '插件管理')
  await approval.getByRole('button', { name: '卸载插件' }).click()
  await approval.getByRole('button', { name: '确认卸载' }).click()
  await approval.waitFor({ state: 'detached' })
  await summary.getByRole('switch', { checked: true }).waitFor()
  await button('关闭设置').click()
  await shield.waitFor({ state: 'detached' })
  console.log('✓ Bundled plugins, first-use consent, manual approval and uninstall')
}
