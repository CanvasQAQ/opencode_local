'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

module.exports = async function checkSidebar({ app, page, button, input, output }) {
  const sidebar = page.locator('.sidebar')
  const view = sidebar.locator('.projects')
  const project = (name) => sidebar.getByRole('region', { name, exact: true })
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
  await input.fill(draft)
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
  assert.equal(await demo.locator('.treeToggle .lucide-folder-open').isVisible(), true)
  const time = (name) => button(name).locator('time')
  assert.equal(await sidebar.locator('time').count(), recent + 5)
  assert.equal(await time('示例会话').textContent(), '刚刚')
  assert.equal(await time('整理项目结构').textContent(), '53分钟前')
  assert.equal(await time('启动时恢复连接').textContent(), '1天前')
  assert.equal(await time('修复导出文件的编码问题与下载状态').textContent(), '1小时前')
  assert.equal(await time('梳理安装步骤').textContent(), '1天前')
  await shot('sidebar-projects')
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
  await button('折叠 design-system').click()
  await button('折叠 docs').click()
  assert.ok((await roots.count()) > recent)
  await button('展开 docs').click()
  await button('展开 design-system').click()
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
  await more.press('Enter')
  await count(44)
  assert.ok(await focused(roots.nth(recent + 30).locator('.sessionLink')))
  assert.equal(await time('重试策略').textContent(), '1周前')
  await demo.locator('.lessSessions').press('Enter')
  await count(recent)
  assert.ok(await focused(more))
  await button('折叠 demo').click()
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
  await button('展开 demo').waitFor()
  await search.fill('重试上限')
  await button('重试策略').waitFor()
  await button('重试上限').waitFor()
  await search.press('Escape')
  await button('展开 demo').waitFor()
  await search.fill('重试上限')
  await search.press('ArrowDown')
  assert.equal(await button('重试上限').evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Enter')
  await page.locator('.sessionLink[aria-current="page"][aria-label="重试上限"]').waitFor()
  assert.equal(await search.inputValue(), '')
  await button('重试策略 的子会话 (1)').click()
  await button('重试上限').waitFor({ state: 'hidden' })
  await button('重试策略 的子会话 (1)').click()
  await button('重试上限').waitFor()
  await input.fill('子会话草稿')
  await button('示例会话').click()
  await button('重试策略 的子会话 (1)').click()
  await button('重试策略').locator('[aria-label="有草稿"]').waitFor()
  assert.equal(await input.inputValue(), draft)
  await app.evaluate(({ app }, child) => {
    app.fixtures.get('test.example').fixture.askCommand('/work/demo', child, 'pwd')
  }, child)
  await button('重试策略').locator('[aria-label="有待处理请求"]').waitFor()
  await button('待处理 1').click()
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
  console.log(
    '✓ Project hierarchy, scoped actions, sticky header, long history, nested search, drafts and pending requests',
  )
}
