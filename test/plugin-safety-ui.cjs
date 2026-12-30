'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

// Serialized as a development plugin. All checks run in its worker.
function activate(api) {
  api.commands.register('check', async () => {
    const failures = []
    for (const name of [
      'window',
      'document',
      'desktop',
      'require',
      'process',
      'indexedDB',
      'caches',
      'BroadcastChannel',
    ]) {
      if (typeof globalThis[name] !== 'undefined') failures.push(name)
    }
    if (self.navigator.storage || self.navigator.locks) failures.push('shared storage')
    async function expectDenied(name, request) {
      try {
        await request()
        failures.push(name)
      } catch {}
    }
    await expectDenied('project.read', () => api.projects.current())
    await expectDenied('session.read', () => api.sessions.current())
    await expectDenied('message.read', () => api.messages.list('ses_demo'))
    await expectDenied('composer.read', () => api.composer.get())
    await expectDenied('permission.read', () => api.permissions.list())
    await expectDenied('file.read', () => api.files.read('README.md'))
    await expectDenied('host.current', () => api.host.current())
    await expectDenied('host.read', () => api.host.readText('/proc/meminfo'))
    await expectDenied('host.exec', () => api.host.exec('uptime'))
    await expectDenied('host.network', () => api.host.fetch('https://service.example/'))
    await expectDenied('theme', () => api.theme.current())
    await expectDenied('connect-src', () => fetch('/'))
    await expectDenied('eval', () => globalThis.eval('1 + 1'))

    // A working storage round-trip distinguishes access control from a broken bridge.
    try {
      await api.storage.set('test', { value: 42 })
      if ((await api.storage.get('test'))?.value !== 42) failures.push('storage.get')
    } catch {
      failures.push('storage')
    }
    await api.ui.show({
      title: '插件自检',
      text: failures.length ? '检查失败 ' + failures.join(', ') : '权限隔离和存储读写通过',
      view: 'dialog',
    })
  })
}

module.exports = async function checkPluginSafety({ app, page, button, input, data }) {
  const directory = fs.mkdtempSync(path.join(data, 'safety-'))
  const manifest = {
    api: 2,
    id: 'safety-check',
    name: '隔离测试',
    version: '1.0.0',
    permissions: ['storage'],
    commands: [{ id: 'check', title: '插件自检', menu: ['composer.toolbar'], pinned: true }],
  }
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  fs.writeFileSync(path.join(directory, 'index.js'), activate.toString())
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    dialog.showMessageBox = async () => ({ response: 1 })
  }, directory)

  const draft = '未授权的插件不可读取这段草稿'
  await input.fill(draft)
  await setting(button, '插件管理')
  await button('从目录加载').click()
  const entry = page.getByRole('group', { name: '隔离测试', exact: true })
  await entry.waitFor()
  await button('关闭设置').click()
  await button('插件自检').click()
  const result = page.getByRole('dialog', { name: '插件自检', exact: true })
  await result.waitFor()
  const text = await result.innerText()
  await page.keyboard.press('Escape')
  await result.waitFor({ state: 'hidden' })
  await setting(button, '插件管理')
  await entry.getByRole('button', { name: '卸载插件' }).click()
  await entry.getByRole('button', { name: '确认卸载' }).click()
  await page.getByText('尚未安装插件', { exact: true }).waitFor()
  await button('关闭设置').click()
  await button('插件自检').waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), draft)
  await input.fill('')
  assert.match(text, /权限隔离和存储读写通过/)
  console.log(
    '✓ Worker denied DOM, desktop, undeclared reads, network and eval while allowing scoped storage',
  )
}
