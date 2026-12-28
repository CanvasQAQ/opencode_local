'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting, waitForDesktop, checkTitleBar } = require('./navigation.cjs')

module.exports = async function checkSidebar({ app, page, button, input, output }) {
  const sidebar = page.locator('.sidebar')
  const view = sidebar.locator('.projects')
  const project = (name) => sidebar.getByRole('region', { name, exact: true })
  const disclosure = (name, expanded) =>
    sidebar.getByRole('button', { name, exact: true, expanded })
  const demo = project('demo')
  const roots = demo.locator('.sessions > ul > li')
  const search = sidebar.getByLabel('搜索会话', { exact: true })
  const draft = '先核对数据，再调整查询'
  const focused = (el) => el.evaluate((node) => node === document.activeElement)
  const shot = async (name) => {
    await page.mouse.move(400, 240)
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' })
  }
  const count = async (n) => {
    await page.waitForFunction(
      (n) =>
        document.querySelectorAll('[data-directory="/work/demo"] .sessions > ul > li').length === n,
      n,
    )
  }
  const titleBar = page.locator('header.titleBar')
  await input.fill(draft)
  await checkTitleBar(titleBar)
  const chatBar = page.locator('#root > .workspace .chat > .top')
  const title = chatBar.locator('.sessionTitle')
  await title.dblclick()
  const rename = page.getByLabel('会话名称', { exact: true })
  assert.equal(await rename.inputValue(), '示例会话')
  await rename.fill('取消重命名')
  await rename.press('Escape')
  await rename.waitFor({ state: 'hidden' })
  assert.equal(await title.innerText(), '示例会话')
  assert.equal(await input.inputValue(), draft)
  for (const name of ['design-system', 'docs']) {
    await button('添加项目').click()
    await page.getByLabel('项目路径', { exact: true }).fill('/work/' + name)
    await button('打开此目录').click()
    await project(name).getByText('暂无会话').waitFor()
  }
  await button('示例会话').click()
  assert.equal(await input.inputValue(), draft)
  const { child, parent } = await app.evaluate(({ app }) => {
    const server = app.fixtures.get('test.example').fixture
    const now = Date.now()
    const add = (dir, title, minutes, parentID) =>
      server.addSession('/work/' + dir, { title, parentID }, now - minutes * 60000)
    const titles = [
      '整理项目结构',
      '修复导出文件的编码问题与下载状态',
      '补充单元测试',
      '检查依赖版本',
    ]
    titles.forEach((title, i) => add('demo', title, (i + 1) * 53))
    const topics = [
      '启动时恢复连接',
      '导入旧版配置',
      '侧栏快捷键',
      '检查日志轮转',
      '移除未用依赖',
      '重构消息列表',
      '搜索结果高亮',
      '调整对话框宽度',
      '导出 Markdown',
      '空状态展示',
      '整理接口文档',
      '文件预览快捷键',
      '确认缓存上限',
      '保存附件',
      '校验路径',
      '本地数据迁移',
    ]
    for (let i = 1; i <= 38; i++) {
      const age = 1440 * Math.ceil(i / 6) + ((i - 1) % 6) * 53
      add('demo', topics[i - 1] || '旧会话 ' + i, age)
    }
    const parent = add('demo', '重试策略', 14400)
    const child = add('demo', '重试上限', 14400, parent)
    add('design-system', '表单控件对齐', 8)
    add('design-system', '深色模式', 37)
    add('design-system', '更新图标', 112)
    add('docs', '梳理安装步骤', 2000)
    add('docs', '更新示例', 4000)
    return { child, parent }
  })
  await button('更新示例').waitFor()
  const recent = await roots.count()
  assert.ok(recent > 5 && recent < 13, 'Multiple projects should share the available list height')
  assert.equal(await button('旧会话 38').count(), 0)
  const more = demo.locator('.moreSessions')
  assert.equal((await more.innerText()).trim(), '更多会话 (' + (44 - recent) + ')')
  const folder = demo.locator('.treeName span')
  const first = button('示例会话').locator('span')
  assert.ok((await first.boundingBox()).x - (await folder.boundingBox()).x >= 10)
  assert.ok(await disclosure('demo', true).locator('.lucide-folder-open').isVisible())
  const time = (name) => button(name).locator('time')
  assert.equal(await sidebar.locator('time').count(), recent + 5)
  assert.equal(await time('示例会话').textContent(), '刚刚')
  assert.equal(await time('整理项目结构').textContent(), '53分钟前')
  assert.equal(await time('启动时恢复连接').textContent(), '1天前')
  assert.equal(await time('修复导出文件的编码问题与下载状态').textContent(), '1小时前')
  assert.equal(await time('梳理安装步骤').textContent(), '1天前')
  await shot('sidebar-projects')
  const grip = page.getByRole('separator', { name: '调整左侧栏宽度' })
  const width = (visible, saved = visible) =>
    waitForDesktop(
      page,
      async ([visible, saved]) =>
        document.querySelector('.sidebar')?.offsetWidth === visible &&
        (await window.desktop.read()).preferences.sidebarWidth === saved,
      [visible, saved],
    )
  const initial = (await sidebar.boundingBox()).width
  const box = await grip.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + 240)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 96, box.y + 240, { steps: 6 })
  await width(initial + 96, null)
  await page.mouse.up()
  await width(initial + 96)
  await shot('sidebar-resized')
  assert.equal(await page.getByRole('button', { name: /^(切换|收起|关闭|展开)侧栏$/ }).count(), 0)
  await page.keyboard.press('Control+b')
  await sidebar.waitFor({ state: 'hidden' })
  await chatBar.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await width(initial + 96)
  assert.equal(await button('展开侧栏').count(), 0)
  await grip.press('ArrowLeft')
  await width(initial + 80)
  await grip.press('ArrowRight')
  await width(initial + 96)
  await grip.press('Home')
  await width(208)
  assert.ok(await view.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await grip.dblclick()
  await width(initial, null)
  assert.equal(await input.inputValue(), draft)
  const task = (state) =>
    app.evaluate(({ app }, state) => {
      app.fixtures.get('test.example').fixture.setTodos('/work/demo', 'ses_demo', [], state)
    }, state)
  const running = button('示例会话').and(page.locator('[aria-description*="运行中"]'))
  const top = (await button('demo').boundingBox()).y
  await task('busy')
  await running.waitFor()
  assert.match(await running.getAttribute('title'), /运行中/)
  assert.equal((await button('demo').boundingBox()).y, top)
  assert.equal(await sidebar.locator('.activity, .spin, .summary').count(), 0)
  await shot('sidebar-running')
  await button('demo').click()
  assert.equal(await button('demo').innerText(), 'demo')
  assert.equal(await button('demo').locator('svg').count(), 1)
  await button('筛选会话').click()
  await button('运行中').waitFor()
  await shot('sidebar-filters')
  await button('运行中').click()
  await running.waitFor()
  assert.equal(await sidebar.locator('.sessionLink').count(), 1)
  await button('清除筛选').click()
  await disclosure('demo', false).click()
  await task('idle')
  await running.waitFor({ state: 'hidden' })
  await input.focus()
  // Simulate returning to the app after several minutes without a server update.
  await page.evaluate(() => {
    window.originalNow = Date.now
    Date.now = () => window.originalNow() + 180000
    window.dispatchEvent(new Event('focus'))
  })
  try {
    await time('示例会话').filter({ hasText: '3分钟前' }).waitFor({ state: 'attached' })
  } finally {
    await page.evaluate(() => {
      Date.now = window.originalNow
      delete window.originalNow
      window.dispatchEvent(new Event('focus'))
    })
  }
  await time('示例会话').filter({ hasText: '刚刚' }).waitFor({ state: 'attached' })
  // The folder, text and blank space are a single disclosure, including on other projects.
  const design = button('design-system')
  await design.locator('svg').hover()
  assert.ok(await design.locator('.lucide-folder-open').isVisible())
  assert.equal(await design.locator('svg').count(), 1)
  await design.locator('svg').click()
  await disclosure('design-system', false).locator('.lucide-folder').waitFor()
  const docsY = (await button('docs').boundingBox()).y
  await button('docs').locator('span').click()
  await disclosure('docs', false).waitFor()
  assert.equal((await button('docs').boundingBox()).y, docsY)
  assert.equal(await roots.count(), recent)
  assert.equal(await button('示例会话').getAttribute('aria-current'), 'page')
  assert.equal(await input.inputValue(), draft)
  await disclosure('项目', true).click()
  await view.waitFor({ state: 'hidden' })
  await search.fill('更新示例')
  await button('更新示例').waitFor()
  await button('docs').click()
  await button('更新示例').waitFor({ state: 'hidden' })
  await search.press('Escape')
  await disclosure('项目', false).press('Enter')
  await disclosure('docs', false).press('ArrowRight')
  await disclosure('docs', true).waitFor()
  await disclosure('design-system', false).click({ position: { x: 145, y: 16 } })
  await button('深色模式').waitFor()
  await count(recent)
  await button('整理项目结构').hover()
  await button('整理项目结构 的会话操作').click()
  await page.getByRole('dialog', { name: '会话快捷操作' }).getByText('整理项目结构').waitFor()
  await page.mouse.move(420, 300)
  await page.keyboard.press('Escape')
  assert.ok(await focused(button('整理项目结构')))
  await button('整理项目结构').press('Shift+F10')
  await page.getByRole('dialog', { name: '会话快捷操作' }).waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await focused(button('整理项目结构')))
  await demo.locator('.treeName').hover()
  await demo.getByRole('button', { name: '项目操作' }).click()
  await page.mouse.move(420, 300)
  await page.keyboard.press('Escape')
  assert.ok(await focused(demo.locator('.treeName')))
  assert.equal(await input.inputValue(), draft)
  await more.press('Enter')
  await count(recent + 30)
  assert.ok(await focused(roots.nth(recent).locator('.sessionLink')))
  await button('示例会话').focus()
  assert.equal(await demo.locator('.sessions > ul').count(), 1)
  assert.equal(await demo.locator('.sessions small').count(), 0)
  for (const label of await demo.locator('time').allTextContents())
    assert.match(label, /^(刚刚|\d+(分钟|小时|天|周|个月|年)前)$/)
  await button('启动时恢复连接').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  assert.ok(
    Math.abs((await demo.locator('.item').boundingBox()).y - (await view.boundingBox()).y) < 1,
  )
  await shot('sidebar-scrolled')
  const scroll = await view.evaluate((el) => el.scrollTop)
  await disclosure('项目', true).press('ArrowLeft')
  await disclosure('项目', false).press('ArrowRight')
  await count(recent + 30)
  assert.equal(await view.evaluate((el) => el.scrollTop), scroll)
  await button('demo').click()
  await disclosure('demo', false).waitFor()
  assert.equal(await view.evaluate((el) => el.scrollTop), 0)
  await button('demo').press('Space')
  await count(recent + 30)
  await more.press('Enter')
  await count(44)
  assert.ok(await focused(roots.nth(recent + 30).locator('.sessionLink')))
  assert.equal(await time('重试策略').textContent(), '1周前')
  await demo.locator('.lessSessions').press('Enter')
  await count(recent)
  assert.ok(await focused(more))
  await disclosure('demo', true).press('ArrowLeft')
  await roots.first().waitFor({ state: 'detached' })
  await page.keyboard.press('Control+k')
  assert.ok(await focused(search))
  await search.fill('demo')
  await count(30)
  assert.equal(await demo.locator('.sessions > ul').count(), 1)
  await more.press('Enter')
  await count(44)
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
    '旧会话 26',
  )
  await page.keyboard.press('Escape')
  await disclosure('demo', false).waitFor()
  await search.fill('重试上限')
  await button('重试策略').waitFor()
  await button('重试上限').waitFor()
  await search.press('Escape')
  await disclosure('demo', false).waitFor()
  await search.fill('重试上限')
  await search.press('ArrowDown')
  assert.equal(await button('重试上限').evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Enter')
  await page.locator('.sessionLink[aria-current="page"][aria-label="重试上限"]').waitFor()
  assert.equal(await search.inputValue(), '')
  const branch = button('重试策略 的子会话 (1)')
  await branch.click()
  await button('重试上限').waitFor({ state: 'hidden' })
  await button('demo').click()
  await button('demo').click()
  assert.equal(await branch.getAttribute('aria-expanded'), 'false')
  await branch.press('Enter')
  await button('重试上限').waitFor()
  await input.fill('子会话草稿')
  await button('示例会话').click()
  await button('demo').click()
  await button('demo').click()
  await button('重试上限').waitFor()
  await shot('sidebar-children')
  assert.equal(await demo.locator('.projectActions').isVisible(), false)
  const caret = branch.locator('svg')
  const x = (await branch.boundingBox()).x
  await button('重试策略').hover()
  await button('重试策略 的会话操作').waitFor()
  assert.ok(await caret.isVisible())
  assert.equal((await branch.boundingBox()).x, x)
  assert.equal(
    (await button('重试策略').locator('span').boundingBox()).x,
    (await first.boundingBox()).x,
  )
  await branch.click()
  assert.match(await button('重试策略').getAttribute('aria-description'), /有草稿/)
  assert.equal(await button('重试策略').locator('.lucide-pencil').count(), 0)
  assert.equal(await input.inputValue(), draft)
  await app.evaluate(({ app }, child) => {
    app.fixtures.get('test.example').fixture.askCommand('/work/demo', child, 'pwd')
  }, child)
  await button('重试策略').locator('[aria-label="有待处理请求"]').waitFor()
  await button('demo').click()
  await button('demo').getByLabel('有待处理请求').waitFor()
  await button('筛选会话').press('ArrowDown')
  await button('待处理').waitFor()
  assert.ok(await focused(button('待处理')))
  await page.keyboard.press('Enter')
  assert.equal(await demo.locator('.sessionLink').count(), 2)
  assert.ok((await button('重试策略').getAttribute('title')).endsWith(parent))
  await button('重试上限').click()
  assert.equal(await input.inputValue(), '子会话草稿')
  await button('拒绝').click()
  await button('停止生成').waitFor({ state: 'hidden' })
  await button('示例会话').click()
  const docs = project('docs')
  await docs.locator('.treeName').hover()
  await button('在 docs 中新建会话').click()
  assert.equal(await docs.locator('.treeName').getAttribute('aria-current'), 'location')
  await page.waitForFunction(
    () => document.activeElement === document.querySelector('footer.page textarea'),
  )
  await button('示例会话').click()
  assert.equal(await input.inputValue(), draft)
  assert.equal(await branch.getAttribute('aria-expanded'), 'true')
  await button('重试上限').waitFor()
  await setting(button, '深色')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 600))
  await page.waitForFunction(() => innerWidth <= 880)
  await page.waitForFunction(
    (n) =>
      document.querySelectorAll('[data-directory="/work/demo"] .sessions > ul > li').length < n,
    recent,
  )
  await view.evaluate((el) => {
    el.scrollTop = 0
  })
  await shot('sidebar-compact')
  assert.ok(await view.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(
    await sidebar
      .locator('.sessionLink span')
      .evaluateAll((els) => els.every((el) => el.clientWidth > 60)),
  )
  await app.evaluate(({ app }, parentID) => {
    app.fixtures.get('test.example').fixture.addSession('/work/demo', {
      title: '验证并发请求达到重试上限后的错误提示',
      parentID,
    })
  }, child)
  const nested = button('重试上限 的子会话 (1)')
  await nested.click()
  await button('验证并发请求达到重试上限后的错误提示').waitFor()
  await button('重试策略').press('ArrowLeft')
  await nested.waitFor({ state: 'hidden' })
  await button('重试策略').press('ArrowRight')
  await disclosure('重试上限 的子会话 (1)', true).waitFor()
  assert.ok((await nested.boundingBox()).x > (await branch.boundingBox()).x)
  assert.ok(await view.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await shot('sidebar-nested')
  await grip.press('End')
  await width(520)
  const files = chatBar.getByRole('button', { name: '文件', exact: true })
  await files.click()
  await page.locator('.inspector').waitFor()
  assert.equal(await files.getAttribute('aria-pressed'), 'true')
  await checkTitleBar(titleBar)
  const available = await page.evaluate(() => innerWidth - 340 - 270)
  await width(available, 520)
  assert.ok((await page.locator('.chat').boundingBox()).width >= 340)
  assert.ok(await page.locator('.workspace').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await shot('sidebar-both')
  const longName = '检查项目设置和会话历史'.repeat(10)
  await title.dblclick()
  await rename.fill(longName)
  await rename.press('Enter')
  await chatBar.getByText(longName, { exact: true }).waitFor()
  assert.ok(await chatBar.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await title.evaluate((el) => el.clientWidth > 60 && el.scrollWidth > el.clientWidth))
  await shot('titlebar-long')
  await button('README.md').click()
  await button('引用文件').click()
  await button('关闭面板').click()
  await width(520)
  assert.equal(await files.getAttribute('aria-pressed'), 'false')
  await grip.press('Enter')
  await width(224, null)
  // An attachment isn't persisted with the draft. Cancel a native close request.
  const prompt = await app.evaluate(
    ({ BrowserWindow, dialog }) =>
      new Promise((resolve) => {
        const original = dialog.showMessageBoxSync
        dialog.showMessageBoxSync = (_, options) => {
          dialog.showMessageBoxSync = original
          resolve(options.message)
          return options.cancelId
        }
        BrowserWindow.getAllWindows()[0].close()
      }),
  )
  assert.match(prompt, /未发送/)
  await page.getByTitle('README.md · 移除').waitFor()
  assert.equal(await input.inputValue(), draft)
  console.log(
    '✓ Title bar drag regions, session rename, native controls and cancelled window close',
  )
  console.log('✓ Sidebar resizing, saved width, keyboard controls and narrow split view')
  console.log(
    '✓ Project hierarchy, scoped actions, sticky header, long history, nested search, drafts and pending requests',
  )
}
