'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

module.exports = async function checkPluginHost({ app, page, button, output }) {
  const entry = page.getByRole('group', { name: '主机内存', exact: true })
  const icon = page.locator('.statusStrip').getByRole('button', { name: '主机内存' })
  const popup = page.getByRole('dialog', { name: '主机内存' })
  const state = () => app.evaluate(({ app }) => app.hostChecks)
  await app.evaluate(({ app, dialog }, directory) => {
    const checks = (app.hostChecks = { prompts: [], reads: [] })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] })
    dialog.showMessageBox = async (_parent, options) => {
      checks.prompts.push(options)
      // Accept installation, refuse the first host prompt, then grant access.
      return { response: checks.prompts.length === 2 ? 0 : 1 }
    }
    app.testHostRequest = async (host, request) => {
      checks.reads.push({ host, request })
      const available = checks.reads.length === 1 ? 2097152 : 4194304
      return 'MemTotal:       8388608 kB\nMemAvailable:   ' + available + ' kB\n'
    }
  }, path.resolve('plugin-sdk/examples/host-status'))
  await setting(button, '插件管理')
  await button('从目录加载').click()
  await entry.waitFor()
  await button('关闭设置').click()
  await icon.locator('[data-type="icon"]').waitFor()
  await icon.click()
  await popup.getByText('未授权读取 /proc/meminfo').waitFor()
  assert.equal((await state()).prompts.length, 1)
  await button('授权并刷新').click()
  await app.evaluate(async ({ app }) => {
    for (let i = 0; i < 100 && app.hostChecks.prompts.length < 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const denied = await state()
  assert.equal(denied.prompts.length, 2)
  assert.match(denied.prompts[1].message, /test\.example/)
  assert.match(denied.prompts[1].detail, /\/proc\/meminfo/)
  assert.equal(denied.reads.length, 0)
  await button('授权并刷新').click()
  await icon.locator('[data-type="ring"]').waitFor()
  await popup.getByText('75%', { exact: true }).waitFor()
  await popup.getByText('6.0 GiB / 8.0 GiB').waitFor()
  await page.screenshot({
    path: path.join(output, 'plugin-host.png'),
    scale: 'css',
    clip: { x: 0, y: await page.evaluate(() => innerHeight - 340), width: 552, height: 340 },
  })
  await button('立即刷新').click()
  await popup.getByText('50%', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await icon.hover()
  await page.getByRole('tooltip').filter({ hasText: '50%' }).waitFor()
  const refreshed = await state()
  assert.equal(refreshed.prompts.length, 3)
  assert.equal(refreshed.reads.length, 2)
  for (const { host, request } of refreshed.reads) {
    assert.equal(host, 'test.example')
    assert.equal(request.op, 'readText')
    assert.equal(request.path, '/proc/meminfo')
    assert.ok(request.directory)
  }
  await setting(button, '插件管理')
  await entry.getByRole('button', { name: '插件详情' }).click()
  await entry.getByRole('button', { name: '重新加载' }).click()
  await button('关闭设置').click()
  await icon.locator('[data-type="icon"]').waitFor()
  await icon.click()
  await popup.getByText('未授权读取 /proc/meminfo').waitFor()
  assert.deepEqual(await state(), refreshed)
  await page.keyboard.press('Escape')
  await setting(button, '插件管理')
  await entry.getByRole('button', { name: '卸载插件' }).click()
  await entry.getByRole('button', { name: '确认卸载' }).click()
  await entry.waitFor({ state: 'detached' })
  await button('关闭设置').click()
  await icon.waitFor({ state: 'detached' })
  console.log('✓ Host status consent, SSH reads, manual refresh and Worker grant cleanup')
}
