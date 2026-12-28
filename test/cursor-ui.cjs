'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting, waitForDesktop } = require('./navigation.cjs')

module.exports = async ({ app, page, button, option, input, send, visible, output }) => {
  const screenshot = (name) =>
    page.screenshot({ path: path.join(output, 'cursor-' + name + '.png'), scale: 'css' })
  const calls = () => app.evaluate(({ app }) => app.agentCalls || [])
  const profiles = (name) =>
    app.evaluate(({ app }, value) => {
      app.cursorProfile = value
    }, name)
  const mode = button('Cursor 模式')
  const model = button('Cursor 模型')
  const search = page.getByLabel('搜索模型', { exact: true })
  const stop = button('停止生成')
  const idle = () => stop.waitFor({ state: 'hidden' })
  const transcript = page.locator('.transcript')
  const activity = transcript.locator('details.turnActivity > summary')
  const popup = page.locator('.modelPopup:popover-open')
  const open = async () => {
    await button('新建会话').and(page.locator('.newChat')).click()
    await button('会话引擎').click()
    await option('Cursor').click()
    await mode.waitFor()
  }
  const setMode = async (label) => {
    await mode.click()
    await option(label).click()
    assert.equal(await mode.getAttribute('value'), label.toLowerCase())
  }
  const refresh = async (profile) => {
    await profiles(profile)
    await model.click()
    await button('刷新模型列表').click()
    await page.locator('button[aria-label="刷新模型列表"]:enabled').waitFor()
  }
  assert.equal(await app.evaluate(({ app }) => app.agentProbes?.length || 0), 0)
  await open()
  await input.fill('查看')
  await button('引用项目文件').click()
  await page.locator('.suggestions button').filter({ hasText: 'README.md' }).click()
  assert.equal(await input.inputValue(), '查看README.md ')
  await input.fill('/models')
  await input.press('Enter')
  await search.waitFor()
  assert.equal(await input.inputValue(), '')
  await page.keyboard.press('Escape')
  await input.fill('保留草稿')
  await mode.click()
  await screenshot('modes')
  await option('Plan').click()
  await model.click()
  await button('Composer 2').waitFor()
  await screenshot('models')
  await search.fill('sonnet')
  await search.press('Enter')
  assert.equal(await model.getAttribute('value'), 'sonnet-4.6')
  assert.equal(await mode.getAttribute('value'), 'plan')
  assert.equal(await input.inputValue(), '保留草稿')
  assert.ok(await input.evaluate((el) => document.activeElement === el))
  assert.deepEqual(await calls(), [])
  const prompt = '检查会话恢复逻辑并运行测试'
  await send(prompt)
  await activity.filter({ hasText: '正在读取文件' }).waitFor()
  await visible('我先看一下恢复会话时如何选择历史记录。')
  await activity.filter({ hasText: '正在执行命令' }).waitFor()
  await page.locator('.todos').filter({ hasText: '1/2' }).waitFor()
  await stop.waitFor()
  const running = await page.locator('.workspace').innerText()
  assert.doesNotMatch(running, /12 项测试|src\/index\.js|npm test/)
  assert.equal(running.match(/正在执行命令/g)?.length, 1)
  await screenshot('running')
  await page.locator('.todos button').first().click()
  await visible('核对会话恢复逻辑')
  await page.locator('.todos button').first().click()
  await activity.click()
  const shell = transcript.locator('.tool').filter({ hasText: 'npm test' })
  await shell.getByText('运行中').waitFor()
  await page.waitForFunction(
    () => {
      const text = document.querySelector('.transcript').innerText
      return text.includes('恢复时使用了') && !text.includes('没有串到其他会话')
    },
    undefined,
    { polling: 30 },
  )
  await stop.waitFor()
  await idle()
  await visible('12 项测试全部通过')
  await page.locator('.todos').filter({ hasText: '2/2' }).waitFor()
  assert.equal(await page.locator('.todos').count(), 1)
  // A user-opened trace stays open across deltas and the final reply.
  assert.equal(await shell.getByText('已完成').isVisible(), true)
  await activity.click()
  const body = await transcript.innerText()
  assert.equal(body.match(/12 项测试全部通过/g)?.length, 1)
  assert.doesNotMatch(body, /先看一下恢复会话|src\/index\.js|npm test|已思考|updateTodos/)
  assert.match(await activity.innerText(), /执行过程.*4 次调用/s)
  await screenshot('compact')
  await page.evaluate(() => {
    const { writeText } = navigator.clipboard
    window.restoreCursorClipboard = () => (navigator.clipboard.writeText = writeText)
    navigator.clipboard.writeText = async (value) => {
      window.copiedCursorReply = value
    }
  })
  try {
    await transcript.locator('article.assistant').getByRole('button', { name: '复制消息' }).click()
    assert.equal(
      await page.evaluate(() => window.copiedCursorReply),
      '恢复时使用了原会话 ID。**12 项测试全部通过**，没有串到其他会话。',
    )
  } finally {
    await page.evaluate(() => {
      window.restoreCursorClipboard()
      delete window.restoreCursorClipboard
      delete window.copiedCursorReply
    })
  }
  await activity.click()
  assert.equal(await transcript.locator('.tool').count(), 4)
  const trace = await transcript.innerText()
  assert.equal(trace.match(/先看一下恢复会话/g)?.length, 1)
  assert.match(trace, /先看一下恢复会话.*read.*npm test.*12 项测试/s)
  await transcript.locator('.reasoning summary').click()
  await visible('先定位恢复入口，再验证会话之间的隔离。')
  await shell.locator('summary').click()
  await shell.getByText(/12 tests passed/).waitFor()
  assert.match(await shell.innerText(), /退出码 0/)
  assert.doesNotMatch(await transcript.innerText(), /private file body|hidden-credential/)
  await button('本轮详情').click()
  const usage = page.locator('.usagePopup:popover-open')
  await usage.waitFor()
  assert.match(await usage.innerText(), /1,430/)
  assert.match(await usage.innerText(), /sonnet-4\.6/)
  await screenshot('trace')
  await page.keyboard.press('Escape')
  await transcript.locator('.tool').filter({ hasText: 'src/index.js' }).locator('summary').click()
  await button('打开文件 src/index.js').click()
  await page
    .getByText(/Hello, world!/)
    .first()
    .waitFor()
  await button('关闭面板').click()
  const first = (await calls())[0].argv
  assert.ok(first.includes('--stream-partial-output') && first.includes('--mode=plan'))
  assert.equal(first[first.indexOf('--model') + 1], 'sonnet-4.6')
  assert.ok(first.includes('--force') && !first.some((arg) => arg.startsWith('--resume')))
  await waitForDesktop(
    page,
    async () => (await window.desktop.read()).agentSessions[0]?.mode === 'plan',
  )
  await button('示例会话').click()
  await button('模型与思考强度').waitFor()
  assert.equal(await mode.count(), 0)
  await open()
  assert.equal(await mode.getAttribute('value'), 'agent')
  assert.equal(await model.getAttribute('value'), '')
  await button(prompt).click()
  assert.equal(await mode.getAttribute('value'), 'plan')
  assert.equal(await model.getAttribute('value'), 'sonnet-4.6')
  assert.equal(await app.evaluate(({ app }) => app.agentProbes.length), 2)
  console.log(
    '✓ Cursor model discovery, mode, live text, tools, task progress, reasoning, usage and session isolation',
  )

  await page.reload()
  await mode.waitFor()
  await visible('12 项测试全部通过')
  assert.equal(await activity.count(), 0)
  assert.doesNotMatch(await transcript.innerText(), /先看一下恢复会话/)
  assert.equal(await mode.getAttribute('value'), 'plan')
  assert.equal(await model.getAttribute('value'), 'sonnet-4.6')
  await setMode('Ask')
  await refresh('unavailable')
  await visible('列表暂不可用，可输入模型 ID')
  assert.doesNotMatch(await popup.innerText(), /private credentials/)
  await search.fill('--resume=wrong')
  await visible('未找到模型')
  const custom = 'custom-name[context=1m,effort=high,fast=false]'
  await search.fill(custom)
  await search.press('Enter')
  assert.equal(await model.getAttribute('value'), custom)
  const size = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const old = win.getSize()
    win.setSize(880, 600)
    return old
  })
  await button('终端').click()
  await button('新建终端').waitFor()
  await input.fill('第一条是什么')
  await screenshot('narrow')
  assert.ok(await page.locator('.toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await model.click()
  await search.waitFor()
  assert.ok(
    await popup.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
    }),
  )
  await page.keyboard.press('Escape')
  await button('关闭面板').click()
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
    size,
  )
  await send('第一条是什么')
  await visible('第2轮 · ' + prompt)
  await idle()
  const second = (await calls()).at(-1).argv
  const resume = second.find((arg) => arg.startsWith('--resume='))
  assert.ok(resume && second.includes('--mode=ask'))
  assert.equal(second[second.indexOf('--model') + 1], custom)
  await setting(button, '深色')
  await screenshot('dark')
  await refresh('legacy')
  await visible('当前 CLI 不支持切换模型')
  await button('跟随 CLI 默认').click()
  await mode.click()
  assert.equal(await option('Ask').getAttribute('aria-disabled'), 'true')
  await option('Agent').click()
  await send('旧版兼容')
  await visible('第3轮 · 旧版兼容')
  await idle()
  const third = (await calls()).at(-1).argv
  assert.ok(third.includes(resume) && third.includes('--force'))
  assert.ok(!third.some((arg) => arg.startsWith('--mode') || arg === '--stream-partial-output'))
  assert.equal((await calls()).length, 3)
  console.log(
    '✓ Restored model and mode, manual parameterized ID, refresh, legacy capability fallback and explicit resume',
  )

  await refresh('')
  await button('GPT-5.4').click()
  await page.getByRole('group', { name: '思考强度' }).waitFor()
  await screenshot('effort')
  await button('高').click()
  assert.equal(await model.getAttribute('value'), 'gpt-5.4-high')
  await model.click()
  assert.equal(await button('高').getAttribute('aria-pressed'), 'true')
  await search.fill('gpt-5.4-low')
  await search.press('Enter')
  assert.equal(await model.getAttribute('value'), 'gpt-5.4-low')
  await input.fill('/pl')
  await page.locator('.suggestions button').filter({ hasText: '/plan' }).waitFor()
  await input.press('Tab')
  assert.equal(await mode.getAttribute('value'), 'plan')
  assert.equal(await input.inputValue(), '')
  await send('慢回复 先审核')
  await stop.waitFor()
  await input.fill('/ask 列出风险')
  await input.press('Alt+Enter')
  await visible('列出风险')
  await setMode('Agent')
  await model.click()
  await button('Auto').click()
  await send('再总结')
  await page.locator('.queueItems').getByText('再总结').waitFor()
  await input.fill('不能清空我的新草稿')
  await screenshot('queue')
  await visible('第6轮 · 再总结')
  await idle()
  assert.equal(await input.inputValue(), '不能清空我的新草稿')
  const jobs = (await calls()).slice(-3).map(({ argv }) => argv)
  assert.ok(jobs.every((argv) => argv.includes(resume) && argv.includes('--force')))
  assert.ok(jobs[0].includes('--mode=plan') && jobs[0].includes('gpt-5.4-low'))
  assert.ok(jobs[1].includes('--mode=ask') && jobs[1].includes('gpt-5.4-low'))
  assert.equal(jobs[1].at(-1), '列出风险')
  assert.ok(!jobs[2].some((arg) => arg.startsWith('--mode=')) && jobs[2].includes('auto'))
  assert.equal(await page.locator('.queueItems').count(), 0)
  const last = transcript.locator('article.user').last()
  await last.hover()
  await last.getByLabel('重试此消息').click()
  await visible('第7轮 · 再总结')
  await idle()
  assert.equal(await input.inputValue(), '不能清空我的新草稿')
  await input.fill('')
  await last.hover()
  await last.getByLabel('编辑并重新发送').click()
  assert.equal(await input.inputValue(), '再总结')
  await send('模拟等待')
  await visible('等待停止')
  assert.equal(await activity.count(), 0)
  assert.match(await transcript.locator('.running time').innerText(), /\d+ 秒/)
  await send('停止后保留')
  await page.locator('.queueItems').getByText('停止后保留').waitFor()
  await stop.click()
  await idle()
  await button('继续发送队列').waitFor()
  assert.equal((await calls()).length, 8)
  await button('继续发送队列').click()
  await visible('第9轮 · 停止后保留')
  await idle()
  await app.evaluate(({ app }) => {
    app.lastNotification = null
  })
  await send('慢回复 后台')
  await stop.waitFor()
  await send('不要切错会话')
  await page.locator('.queueItems').getByText('不要切错会话').waitFor()
  await button('示例会话').click()
  await button(prompt).and(page.locator('[aria-description*="未读"]')).waitFor()
  assert.equal(await button(prompt).locator('.dot, [aria-label="未读"]').count(), 0)
  for (let tries = 0; tries < 50; tries++) {
    if (await app.evaluate(({ app }) => !!app.lastNotification)) break
    await page.waitForTimeout(50)
  }
  assert.equal(await app.evaluate(({ app }) => app.lastNotification?.body), '本轮对话已完成')
  await app.evaluate(({ app }) => app.lastNotification.emit('click'))
  await button('继续发送队列').waitFor()
  assert.equal((await calls()).length, 10)
  await button('移出队列').click()
  await page.locator('.queueItems').waitFor({ state: 'hidden' })
  assert.deepEqual(
    await app.evaluate(({ app }) =>
      app.requests.filter((r) => JSON.stringify(r).includes('cli_cursor')),
    ),
    [],
  )
  console.log(
    '✓ Local mode shortcuts, ordered queue settings, draft-safe retry and edit, pause after cancellation or navigation',
  )
  await send('/plan 制定实现计划')
  await visible('实施计划')
  await idle()
  assert.equal(await transcript.getByText('本次分两步实施。', { exact: true }).count(), 1)
  assert.match(await activity.last().innerText(), /1 次调用/)
  assert.doesNotMatch(await transcript.innerText(), /createPlan/)
  await screenshot('plan')
  await activity.last().click()
  assert.equal(await transcript.locator('article.assistant').last().locator('.tool').count(), 1)
  await button('转到 Agent').click()
  assert.equal(await input.inputValue(), '请按上面的计划执行。')
  assert.equal(await mode.getAttribute('value'), 'agent')
  assert.equal((await calls()).length, 11)
  assert.ok((await calls()).at(-1).argv.includes('--mode=plan'))
  console.log(
    '✓ Displayed plan-only tool content, prepared an editable handoff without starting a command',
  )
  await button('会话操作').click()
  await button('重命名').click()
  await page.getByLabel('会话名称', { exact: true }).fill('恢复方案')
  await button('保存').click()
  const renamed = button('恢复方案')
  await renamed.waitFor()
  const id = await renamed.getAttribute('data-session-id')
  await button('会话操作').click()
  await button('交接给 OpenCode').click()
  const content = page.getByLabel('交接内容')
  assert.match(await content.inputValue(), /制定实现计划[\s\S]*实施计划/)
  assert.doesNotMatch(
    await content.inputValue(),
    /createPlan|先定位恢复入口|npm test|hidden-credential/,
  )
  await page.getByLabel('目标会话').selectOption('ses_demo')
  await screenshot('handoff')
  await button('写入草稿').click()
  await button('模型与思考强度').waitFor()
  assert.match(await input.inputValue(), /核对原会话 ID/)
  await button('会话操作').click()
  await button('交接给 Cursor').click()
  await page.getByLabel('目标会话').selectOption(id)
  await content.fill('继续处理这个问题')
  await button('写入草稿').click()
  await mode.waitFor()
  assert.equal(await input.inputValue(), '请按上面的计划执行。\n\n继续处理这个问题')
  assert.equal((await calls()).length, 11)
  await input.fill('')
  await page.reload()
  await renamed.waitFor()
  await visible('实施计划')
  assert.equal(await mode.getAttribute('value'), 'plan')
  await send('第一条是什么')
  await visible('第12轮 · ' + prompt)
  await idle()
  assert.ok((await calls()).at(-1).argv.includes(resume))
  assert.deepEqual(
    await app.evaluate(({ app }) =>
      app.requests.filter((r) => JSON.stringify(r).includes('cli_cursor')),
    ),
    [],
  )
  console.log(
    '✓ In-project handoff between engines preserves drafts, local rename and resume survive reload',
  )
}
