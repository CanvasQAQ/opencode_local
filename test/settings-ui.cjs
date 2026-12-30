'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { waitForDesktop } = require('./navigation.cjs')

module.exports = async function checkSettings({ app, page, input, button, output }) {
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const field = (name) => settings.getByLabel(name, { exact: true })
  const shot = (name) => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' })
  const draft = '切换设置分类不会提交或丢弃对话草稿'
  const win = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return { visible: win.isVisible(), focused: win.isFocused(), size: win.getSize() }
  })
  if (process.env.CHAMBER_TEST_SHOW !== '1') {
    assert.equal(win.visible, false)
    assert.equal(win.focused, false)
  }
  const resize = (size) =>
    app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
      size,
    )

  async function checkLayout() {
    const layout = await settings.evaluate((dialog) => {
      const rect = (selector) => dialog.querySelector(selector).getBoundingClientRect()
      const center = (selector) => rect(selector).top + rect(selector).height / 2
      const rows = [...dialog.querySelectorAll('.preference')]
      return {
        offset: Math.abs(center('h1') - center('h2')),
        firstRow: Math.abs(
          center('nav button') - center('.appearance, .hostDetails, #cacheLimit, .pluginTabs'),
        ),
        left: rows.map((row) => row.getBoundingClientRect().left - rect('h2').left),
        right: rows.map(
          (row) =>
            row.getBoundingClientRect().right - row.lastElementChild.getBoundingClientRect().right,
        ),
        clipped: [
          ...dialog.querySelectorAll(
            '.settingsPane, .settingsBody, .preference, .hostActions, .pluginManager',
          ),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className),
      }
    })
    assert.ok(layout.offset < 1, JSON.stringify(layout))
    assert.ok(layout.firstRow < 1, JSON.stringify(layout))
    assert.ok(
      [...layout.left, ...layout.right].every((delta) => Math.abs(delta) < 1),
      JSON.stringify(layout),
    )
    assert.deepEqual(layout.clipped, [])
    return settings.boundingBox()
  }

  await input.fill(draft)
  const profile = button('个人菜单')
  const menu = page.getByRole('dialog', { name: '个人菜单', exact: true })
  const localName = field('本地显示名')
  const savedName = profile.locator('.profileName')
  const avatar = profile.locator('.profileAvatar')
  const fallback = await page.evaluate(
    async () => (await window.desktop.read()).preferences.defaultDisplayName,
  )
  assert.ok(fallback)
  assert.equal(await savedName.textContent(), fallback)
  const initial = await avatar.textContent()
  await profile.press('ArrowUp')
  await menu.waitFor()
  await button('设置').waitFor()
  assert.ok(await button('设置').evaluate((node) => node === document.activeElement))
  const popup = await menu.boundingBox()
  assert.ok(popup.y + popup.height <= (await profile.boundingBox()).y)
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await profile.evaluate((node) => node === document.activeElement))

  async function saveName(value, letter) {
    await profile.click()
    await menu.getByRole('button', { name: '设置', exact: true }).click()
    await localName.fill(value)
    await localName.press('Enter')
    await waitForDesktop(
      page,
      async (name) => (await window.desktop.read()).preferences.displayName === name,
      value.trim(),
    )
    await settings.getByRole('button', { name: '保存', exact: true }).waitFor({ state: 'hidden' })
    await button('关闭设置').click()
    assert.equal(await savedName.textContent(), value.trim() || fallback)
    assert.equal(await avatar.textContent(), letter)
    assert.equal(await input.inputValue(), draft)
  }
  await saveName('  alex  ', 'A')
  await profile.click()
  await menu.getByRole('button', { name: '插件管理', exact: true }).waitFor()
  await shot('profile-menu')
  await menu.getByRole('button', { name: '插件管理', exact: true }).click()
  await settings.getByRole('tab', { name: '客户端' }).waitFor()
  await button('关闭设置').click()
  await saveName('林青', '林')
  await saveName('', initial)
  console.log('✓ Personal menu keyboard, profile name, avatar, reset and preserved draft')

  await input.press('Control+Comma')
  await settings.waitFor()
  const box = await checkLayout()
  assert.equal(await settings.getByRole('switch').count(), 4)
  assert.equal(
    await settings.getByRole('region', { name: '系统通知' }).getByRole('switch').count(),
    3,
  )
  await shot('preferences')
  assert.equal(await localName.getAttribute('placeholder'), fallback)
  await localName.fill('未提交的名字')
  await button('主机').click()
  await button('常规').click()
  assert.equal(await localName.inputValue(), '未提交的名字')
  await localName.press('Escape')
  assert.equal(await localName.inputValue(), '')
  const timeout = field('连接等待时间')
  async function chooseTimeout(seconds) {
    await timeout.selectOption(String(seconds))
    await waitForDesktop(
      page,
      async (value) => (await window.desktop.read()).preferences.connectionTimeout === value,
      seconds,
    )
  }
  assert.deepEqual(await timeout.locator('option').allTextContents(), [
    '15 秒',
    '30 秒',
    '60 秒',
    '120 秒',
  ])
  assert.equal(await timeout.inputValue(), '30')
  await chooseTimeout(120)
  const toggle = settings.getByRole('switch', { name: '下载结果' })
  await toggle.press('Space')
  await waitForDesktop(page, async () => !(await window.desktop.read()).preferences.downloads)
  await toggle.check()
  await waitForDesktop(page, async () => (await window.desktop.read()).preferences.downloads)
  await button('常规').press('ArrowDown')
  await field('显示名称').waitFor()
  assert.deepEqual(await checkLayout(), box)
  const alias = field('显示名称')
  const width = (await alias.boundingBox()).width
  await alias.fill('开发机')
  assert.equal((await alias.boundingBox()).width, width)
  await shot('preferences-hosts')
  await button('本地数据').click()
  assert.deepEqual(await checkLayout(), box)
  await field('搜索本地记录').waitFor()
  const record = settings.locator('.localLink').first()
  await record.waitFor()
  await shot('preferences-data')
  await record.press('Enter')
  await settings.getByRole('button', { name: '返回记录列表' }).waitFor()
  await page.keyboard.press('Escape')
  await record.waitFor()
  assert.ok(await record.evaluate((node) => node === document.activeElement))
  await button('插件管理').click()
  await settings.getByRole('tab', { name: '客户端' }).waitFor()
  assert.deepEqual(await checkLayout(), box)
  assert.equal(await page.locator('dialog[open]').count(), 1)
  await shot('preferences-plugins')
  await button('主机').click()
  assert.equal(await alias.inputValue(), '开发机')
  await alias.press('Escape')
  assert.equal(await alias.inputValue(), '')
  await alias.fill('开发机')
  await alias.press('Enter')
  await waitForDesktop(
    page,
    async () => (await window.desktop.read()).profiles[0].alias === '开发机',
  )
  await alias.fill('')
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await waitForDesktop(page, async () => !(await window.desktop.read()).profiles[0].alias)
  await settings.getByRole('button', { name: '管理服务' }).click()
  await settings.getByRole('button', { name: '停止服务' }).waitFor()
  await page.keyboard.press('Escape')
  await settings.getByRole('button', { name: '停止服务' }).waitFor({ state: 'hidden' })
  await settings.waitFor()
  await button('主机').press('Home')
  await page.keyboard.press('Tab')
  assert.ok(await button('关闭设置').evaluate((node) => node === document.activeElement))
  await page.keyboard.press('Tab')
  assert.ok(await button('浅色').evaluate((node) => node === document.activeElement))
  await page.keyboard.press('ArrowRight')
  assert.ok(await button('深色').evaluate((node) => node === document.activeElement))
  await page.waitForSelector('html[data-theme="dark"]')
  await resize([880, 600])
  await page.waitForFunction(() => innerWidth <= 880)
  await checkLayout()
  assert.equal(await timeout.inputValue(), '120')
  await shot('preferences-dark')
  await chooseTimeout(30)
  await button('主机').click()
  await checkLayout()
  await shot('preferences-hosts-dark')
  const diag = page.getByRole('dialog', { name: '连接排障', exact: true })
  const route = await page.evaluate(async () => (await window.desktop.read()).state.route)
  await settings.getByRole('button', { name: '连接排障' }).click()
  await diag.getByRole('button', { name: '复制排障报告' }).waitFor()
  assert.equal(await page.evaluate(async () => (await window.desktop.read()).state.route), route)
  const steps = diag.getByRole('list', { name: '排障步骤' })
  assert.ok(await steps.evaluate((list) => list.scrollWidth <= list.clientWidth))
  await steps.getByText(/PID 1438/).scrollIntoViewIfNeeded()
  await shot('connection-test-dark')
  await page.keyboard.press('Escape')
  await diag.waitFor({ state: 'hidden' })
  assert.equal(
    await page.evaluate(async () => {
      const { state } = await window.desktop.read()
      return (await fetch('/api/session/private-session/message?__oc=' + state.route)).status
    }),
    500,
  )
  await button('连接日志').click()
  const logs = settings.getByRole('list', { name: '连接记录' })
  await logs
    .getByText(/已连接 OpenCode/)
    .first()
    .waitFor()
  assert.match(await logs.innerText(), /test\.example/)
  await logs.getByText(/读取会话记录失败.*HTTP 500/).waitFor()
  assert.match(await logs.innerText(), /GET \/session\/:id\/message/)
  assert.match(await logs.innerText(), /存储空间不足/)
  assert.doesNotMatch(await logs.innerText(), /private-session|private-server-path/)
  await shot('preferences-log-dark')
  assert.ok(await logs.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.evaluate(() => {
    window.savedConfirm = window.confirm
    window.confirm = () => false
  })
  await button('清空全部日志').click()
  assert.ok(await logs.isVisible())
  await page.evaluate(() => (window.confirm = () => true))
  await button('清空全部日志').click()
  await settings.getByText('暂无连接日志').waitFor()
  await page.evaluate(() => {
    window.confirm = window.savedConfirm
    delete window.savedConfirm
  })
  await resize(win.size)
  await button('常规').click()
  assert.equal(await timeout.inputValue(), '30')
  await button('浅色').click()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), draft)
  await input.fill('')
  console.log(
    '✓ Settings alignment, dark and compact layouts, keyboard, notification preferences and host edits',
  )
}
