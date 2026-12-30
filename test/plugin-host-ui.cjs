'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setting, waitForDesktop } = require('./navigation.cjs')

module.exports = async function checkPluginHost({ app, page, button, output, data }) {
  const entry = page.getByRole('group', { name: '主机内存', exact: true })
  const icon = page.locator('.statusStrip').getByRole('button', { name: '主机内存' })
  const popup = page.getByRole('dialog', { name: '主机内存' })
  const consent = page.getByRole('dialog', { name: '主机访问授权' })
  const state = () => app.evaluate(({ app }) => app.hostChecks)
  const shot = (name) =>
    consent.screenshot({ path: path.join(output, name + '.png'), scale: 'css' })
  const inspect = async () => {
    if (!(await popup.isVisible())) await icon.click()
    await popup.waitFor()
  }
  const authorize = async () => {
    await inspect()
    await button('授权并刷新').click()
    await consent.waitFor()
  }
  const remove = async () => {
    await entry.getByRole('button', { name: '卸载插件' }).click()
    await entry.getByRole('button', { name: '确认卸载' }).click()
    await entry.waitFor({ state: 'detached' })
    await button('关闭设置').click()
    await icon.waitFor({ state: 'detached' })
  }
  const directory = fs.mkdtempSync(path.join(data, 'host-example-'))
  fs.cpSync(path.resolve('plugin-sdk/examples/host-status'), directory, { recursive: true })
  await app.evaluate(({ app, dialog }, directory) => {
    const checks = (app.hostChecks = { prompts: [], reads: [] })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] })
    dialog.showMessageBox = async (_parent, options) => {
      checks.prompts.push(options)
      return { response: 1 }
    }
    app.testHostRequest = async (host, request) => {
      checks.reads.push({ host, request })
      const available = checks.reads.length === 1 ? 2097152 : 4194304
      return 'MemTotal:       8388608 kB\nMemAvailable:   ' + available + ' kB\n'
    }
  }, directory)
  if (process.argv[2] === 'plugin-host') {
    await setting(button, '插件管理')
    await entry.getByRole('button', { name: '插件详情' }).click()
    await entry.getByText(/预装插件可在所有主机/).waitFor()
    await entry.getByRole('switch', { checked: false }).click()
    await entry.getByRole('switch', { checked: true }).waitFor()
    await button('关闭设置').click()
    await icon.locator('[data-type="ring"]').waitFor()
    assert.equal(await consent.count(), 0)
    assert.equal((await state()).prompts.length, 1)
    assert.equal((await state()).reads.length, 1)
    await setting(button, '插件管理')
    await remove()
    await app.evaluate(({ app }) => {
      app.hostChecks.reads.length = 0
      app.hostChecks.prompts.length = 0
    })
  }
  await setting(button, '插件管理')
  await button('从目录加载').click()
  await entry.waitFor()
  await button('关闭设置').click()
  await icon.locator('[data-type="icon"]').waitFor()
  await inspect()
  await popup.getByText('未授权读取 /proc/meminfo').waitFor()
  await authorize()
  await consent.getByText('test.example', { exact: true }).waitFor()
  await consent.getByText('/proc/meminfo', { exact: true }).waitFor()
  assert.equal(await consent.getByRole('checkbox').count(), 0)
  await shot('host-access')
  await page.keyboard.press('Escape')
  await consent.waitFor({ state: 'detached' })
  assert.equal((await state()).reads.length, 0)
  await authorize()
  await consent.getByRole('button', { name: '允许', exact: true }).click()
  await icon.locator('[data-type="ring"]').waitFor()
  await inspect()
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
  assert.equal(refreshed.prompts.length, 1)
  assert.equal(refreshed.reads.length, 2)
  for (const { host, request } of refreshed.reads) {
    assert.equal(host, 'test.example')
    assert.equal(request.op, 'readText')
    assert.equal(request.path, '/proc/meminfo')
    assert.ok(request.directory)
  }

  // Check a real route change with the fixture. The authorization must
  // survive, but the previous Worker's in-flight work must be discarded.
  if (process.argv[2] === 'plugin-host') {
    const route = await page.evaluate(async () => (await window.desktop.read()).state.route)
    await app.evaluate(({ app }) => app.testDrop())
    await waitForDesktop(
      page,
      async (route) => {
        const { state } = await window.desktop.read()
        return state.phase === 'online' && state.route !== route
      },
      route,
    )
    await icon.locator('[data-type="ring"]').waitFor()
    await button('添加项目').click()
    await page.getByLabel('项目路径', { exact: true }).fill('/work/other')
    await button('打开此目录').click()
    await button('other').waitFor()
    await icon.locator('[data-type="ring"]').waitFor()
    assert.equal((await state()).reads.at(-1).request.directory, '/work/other')
  }
  await setting(button, '插件管理')
  await entry.getByRole('button', { name: '插件详情' }).click()
  const grant = entry.locator('.hostGrant')
  await grant.getByText('test.example', { exact: true }).waitFor()
  await entry.screenshot({ path: path.join(output, 'host-grants.png'), scale: 'css' })
  await entry.getByRole('button', { name: '重新加载' }).click()
  await button('关闭设置').click()
  await icon.locator('[data-type="ring"]').waitFor()
  await setting(button, '插件管理')
  await entry.getByRole('button', { name: '插件详情' }).click()
  await grant.getByRole('button', { name: '撤销授权' }).click()
  await grant.waitFor({ state: 'detached' })
  await button('关闭设置').click()
  await icon.locator('[data-type="icon"]').waitFor()
  await inspect()
  await popup.getByText('未授权读取 /proc/meminfo').waitFor()
  assert.equal((await state()).prompts.length, 1)
  await page.keyboard.press('Escape')
  await setting(button, '插件管理')
  await remove()

  // A plugin with many resources must still fit in a compact dialog. The
  // fixture only reads the original sample file, never runs these commands.
  const file = path.join(directory, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(file))
  manifest.permissions.push('host.exec', 'host.network')
  manifest.host.files.push('status.json')
  manifest.host.commands = Array.from({ length: 12 }, (_, i) => ({
    program: 'report',
    args: ['--view', 'summary ' + i],
  }))
  manifest.host.requests = [
    { url: 'https://metrics.example/status' },
    { url: 'https://metrics.example/data', method: 'POST' },
  ]
  fs.writeFileSync(file, JSON.stringify(manifest))
  await setting(button, '深色')
  await setting(button, '插件管理')
  await button('从目录加载').click()
  await entry.waitFor()
  await button('关闭设置').click()
  await icon.locator('[data-type="icon"]').waitFor()
  await authorize()
  assert.equal(await consent.getByRole('checkbox').count(), 0)
  assert.doesNotMatch(await consent.innerText(), /当前项目|所有项目/)
  const arg = consent.getByText(/summary 11/)
  assert.equal(await arg.isVisible(), false)
  await shot('host-access-commands')
  await consent.locator('summary').filter({ hasText: '执行命令' }).click()
  await arg.waitFor()
  await arg.scrollIntoViewIfNeeded()
  assert.ok(await consent.getByRole('button', { name: '允许', exact: true }).isVisible())
  await shot('host-access-expanded')
  await consent.getByRole('button', { name: '允许', exact: true }).click()
  await icon.locator('[data-type="ring"]').waitFor()
  await setting(button, '浅色')
  await setting(button, '插件管理')
  await entry.getByRole('button', { name: '插件详情' }).click()
  await grant.getByText('test.example', { exact: true }).waitFor()
  assert.equal(await grant.count(), 1)
  assert.doesNotMatch(await grant.innerText(), /项目|\/work\//)
  await remove()
  console.log('✓ One grant per SSH login, grouped access review, persistence and live revocation')
}
