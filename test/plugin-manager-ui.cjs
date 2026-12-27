'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

module.exports = async function checkPluginManager({ app, page, button, input, output, data }) {
  const draft = '测试期间保留草稿'
  const directory = path.join(data, 'developer-copy')
  fs.cpSync(path.resolve('plugin-sdk/template'), directory, { recursive: true })
  const manifest = path.join(directory, 'manifest.json')
  const summary = require('../plugin-sdk/examples/session-summary/manifest.json')
  const source = path.resolve(
    'dist/plugins/' + summary.id + '-' + summary.version + '.chamber-plugin',
  )
  await app.evaluate(
    ({ dialog }, { directory, source }) => {
      dialog.showOpenDialog = async (_win, options) => ({
        canceled: false,
        filePaths: [options.properties.includes('openDirectory') ? directory : source],
      })
      dialog.showMessageBox = async () => ({ response: 1 })
    },
    { directory, source },
  )

  const dialog = (name) => page.getByRole('dialog', { name, exact: true })
  const manager = page.getByRole('region', { name: '插件管理', exact: true })
  const item = (name) => manager.getByRole('group', { name, exact: true })
  const action = (plugin, name) => plugin.getByRole('button', { name, exact: true })
  const open = async () => {
    if (!(await manager.isVisible())) await setting(button, '插件管理')
    await manager.waitFor()
  }
  const close = async () => {
    if (await manager.isVisible()) await button('关闭设置').click()
    await manager.waitFor({ state: 'hidden' })
  }
  const remove = async (plugin) => {
    await action(plugin, '卸载插件').click()
    await action(plugin, '确认卸载').click()
    await plugin.waitFor({ state: 'detached' })
  }
  const screenshot = (name) =>
    page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' })
  const session = item('会话速览')
  const template = item('提示词模板')
  const toolbar = page.locator('.composer .toolbar')
  const shortcut = action(toolbar, '会话速览')
  const panel = page.getByRole('region', { name: '会话速览', exact: true })

  await input.fill(draft)
  await open()
  await button('从文件安装').click()
  await session.waitFor()
  await button('从目录加载').click()
  await template.waitFor()
  await action(template, '插件详情').click()
  const updated = { ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version: '1.0.9' }
  fs.writeFileSync(manifest, JSON.stringify(updated))
  await action(template, '重新加载').click()
  await template.getByText(updated.version, { exact: true }).waitFor()
  await action(session, '插件详情').click()
  const pin = '固定到工具栏 会话速览'
  await action(session, pin).click()
  await session.getByRole('button', { name: pin, pressed: true }).waitFor()
  await screenshot('plugin-manager')
  await close()
  await shortcut.click()
  await panel.waitFor()
  assert.match(await panel.innerText(), /已加载/)
  assert.match(await panel.innerText(), /用户/)
  assert.match(await panel.innerText(), /助手/)
  await screenshot('plugin-panel')
  await button('面板插件').click()
  await action(dialog('面板插件'), '会话速览').click()
  await dialog('面板插件').waitFor({ state: 'hidden' })
  await panel.waitFor()
  await button('关闭面板').click()
  await panel.waitFor({ state: 'hidden' })

  await open()
  await session.getByRole('switch', { name: '启用插件' }).click()
  await session.getByRole('switch', { checked: false }).waitFor()
  await close()
  await shortcut.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), draft)
  await open()
  await session.getByRole('switch', { name: '启用插件' }).click()
  await session.getByRole('switch', { checked: true }).waitFor()
  await action(session, '插件设置').click()
  const settings = dialog('插件设置')
  await settings.getByRole('switch', { name: '统计助手消息' }).uncheck()
  await button('保存设置').click()
  await settings.waitFor({ state: 'hidden' })
  await close()
  await shortcut.waitFor()
  await page.locator('.sessionTitle').click({ button: 'right' })
  await action(dialog('会话快捷操作'), '会话速览').click()
  await panel.waitFor()
  assert.match(await panel.innerText(), /用户/)
  assert.doesNotMatch(await panel.innerText(), /助手/)
  await button('关闭面板').click()
  await page.locator('article.assistant').last().click({ button: 'right' })
  await button('消息字数').click()
  const count = dialog('消息字数')
  await count.waitFor()
  assert.match(await count.innerText(), /个字符/)
  await page.keyboard.press('Escape')
  await count.waitFor({ state: 'hidden' })

  await open()
  await action(template, '插件设置').click()
  await settings.getByLabel('提示词', { exact: true }).fill('插入文本')
  await button('保存设置').click()
  await settings.waitFor({ state: 'hidden' })
  await close()
  assert.equal(await input.inputValue(), draft)
  await input.focus()
  await input.press('End')
  await page.keyboard.press('Control+Shift+P')
  const search = page.getByRole('combobox', { name: '搜索命令' })
  await search.waitFor()
  await screenshot('plugin-palette')
  await search.fill('提示词')
  await page.getByRole('option', { name: /插入提示词/ }).waitFor()
  await search.press('ArrowDown')
  await search.press('Enter')
  await page.waitForFunction(() =>
    document.querySelector('textarea[aria-label="消息"]').value.includes('插入文本'),
  )
  assert.ok((await input.inputValue()).includes(draft))

  await open()
  await remove(session)
  assert.ok(await template.isVisible())
  await remove(template)
  await manager.getByText('尚未安装插件', { exact: true }).waitFor()
  await close()
  assert.equal(await shortcut.count(), 0)
  await input.fill('')
  console.log(
    '✓ Multiple plugins, developer reload, pinned action, session and message menus, panel, settings, command palette and draft preservation',
  )
}
