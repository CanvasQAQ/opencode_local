'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting, waitForDesktop } = require('./navigation.cjs')
const { modelPicker, narrowPickers } = require('./model-picker-ui.cjs')

module.exports = async (fixture) => {
  const { app, page, button, option, input, send, visible, output } = fixture
  const screenshot = (name) =>
    page.screenshot({ path: path.join(output, 'cursor-' + name + '.png'), scale: 'css' })
  const calls = () => app.evaluate(({ app }) => app.agentCalls || [])
  const profiles = (name) =>
    app.evaluate(({ app }, value) => {
      app.cursorProfile = value
    }, name)
  const mode = button('Cursor 模式')
  const {
    model,
    panel: popup,
    query: search,
    strength,
    slider,
    selectModel,
    clickEdge,
    captureCard,
    captureFlyout,
    showList,
    closeList,
    checkLevel,
  } = modelPicker(fixture, 'Cursor')
  const stop = button('停止生成')
  const idle = () => stop.waitFor({ state: 'hidden' })
  const transcript = page.locator('.transcript')
  const activity = transcript.locator('details.turnActivity > summary')
  const open = async () => {
    await button('新建会话').and(page.locator('.newChat')).click()
    await button('会话引擎').click()
    await option('Cursor').click()
    await mode.waitFor()
    await model.and(page.locator('[value="auto"]')).waitFor()
    assert.equal(await model.innerText(), 'Auto')
  }
  const setMode = async (label) => {
    await mode.click()
    await option(label).click()
    assert.equal(await mode.getAttribute('value'), label.toLowerCase())
  }
  const refresh = async (profile) => {
    await profiles(profile)
    await model.press('ArrowDown')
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
  await option('Composer 2').waitFor()
  assert.equal(await selectModel.innerText(), 'Auto')
  assert.equal(await option('Auto').getAttribute('aria-selected'), 'true')
  assert.equal(await option('跟随 CLI 默认').getAttribute('aria-selected'), 'false')
  assert.equal(await popup.getByRole('option', { name: /^GPT-5\.4/ }).count(), 1)
  assert.equal(await slider.count(), 0)
  await captureFlyout('-auto')
  await screenshot('models')
  await option('GPT-5.4').click()
  assert.equal(await model.getAttribute('value'), 'gpt-5.4')
  await slider.and(page.locator(':focus')).waitFor()
  await checkLevel('默认')
  assert.equal(await selectModel.innerText(), 'GPT-5.4')
  assert.equal(await slider.getAttribute('max'), '2')
  await slider.click()
  await checkLevel('低')
  assert.equal(await model.getAttribute('value'), 'gpt-5.4-low')
  await captureCard('-blue')
  await clickEdge('right')
  await checkLevel('高')
  assert.equal(await model.getAttribute('value'), 'gpt-5.4-high')
  await captureCard()
  await screenshot('effort-light')
  await slider.press('Enter')
  await popup.waitFor({ state: 'hidden' })
  assert.ok(await input.evaluate((el) => document.activeElement === el))
  await model.click()
  await slider.and(page.locator(':focus')).waitFor()
  await checkLevel('高')
  await showList()
  await captureFlyout()
  await screenshot('models-high')
  await search.press('Tab')
  assert.ok(await button('刷新模型列表').evaluate((el) => document.activeElement === el))
  await closeList()
  await showList()
  assert.equal(await option('GPT-5.4').getAttribute('aria-selected'), 'true')
  await option('GPT-5.4').click()
  await checkLevel('高')
  await showList()
  await search.fill('sonnet')
  await search.press('Enter')
  await popup.waitFor({ state: 'hidden' })
  assert.equal(await model.getAttribute('value'), 'sonnet-4.6')
  assert.equal(await strength.count(), 0)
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
  assert.equal(await page.locator('.transcript .spin, .todos .spin').count(), 1)
  const prose = transcript.locator('article.assistant > .chat-text')
  const belowText = () =>
    activity.evaluate((el) => {
      const body = el.closest('article').querySelectorAll(':scope > .chat-text')
      return el.getBoundingClientRect().top >= body[body.length - 1].getBoundingClientRect().bottom
    })
  assert.ok(await belowText())
  await screenshot('running')
  await page.locator('.todos button').first().click()
  await visible('核对会话恢复逻辑')
  await page.locator('.todos button').first().click()
  await activity.click()
  const shell = transcript.locator('.tool').filter({ hasText: 'npm test' })
  await shell.getByText('运行中').waitFor()
  await shell.locator('summary').press('Enter')
  const command = await shell.locator('summary').elementHandle()
  assert.equal(await transcript.locator('.spin').count(), 1)
  await page.waitForFunction(
    () => {
      const text = document.querySelector('.transcript').innerText
      return text.includes('恢复时使用了') && !text.includes('没有串到其他会话')
    },
    undefined,
    { polling: 30 },
  )
  assert.ok(await belowText())
  await stop.waitFor()
  await idle()
  await visible('12 项测试全部通过')
  await page.locator('.todos').filter({ hasText: '2/2' }).waitFor()
  assert.equal(await page.locator('.todos').count(), 1)
  // A user-opened trace stays open across deltas and the final reply.
  assert.equal(await shell.getByText('已完成').isVisible(), true)
  assert.ok(
    await command.evaluate(
      (el) => el.isConnected && el.parentElement.open && document.activeElement === el,
    ),
  )
  await shell.locator('summary').press('Space')
  await activity.click()
  assert.equal(await transcript.locator('.spin').count(), 0)
  assert.ok((await activity.boundingBox()).y < (await prose.boundingBox()).y)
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
  await button('OpenCode 模型').waitFor()
  assert.equal(await mode.count(), 0)
  await open()
  assert.equal(await mode.getAttribute('value'), 'agent')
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
  assert.equal(await popup.getByRole('option').count(), 0)
  const custom = 'custom-name[context=1m,effort=high,fast=false]'
  await search.fill(custom)
  await search.press('Enter')
  await popup.waitFor({ state: 'hidden' })
  assert.ok(await input.evaluate((el) => document.activeElement === el))
  assert.equal(await model.getAttribute('value'), custom)
  await input.fill('第一条是什么')
  await narrowPickers(fixture, 'Cursor', true)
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
  await option('跟随 CLI 默认').click()
  await mode.click()
  assert.equal(await option('Ask').getAttribute('aria-disabled'), 'true')
  await option('Agent').click()
  await send('旧版兼容')
  await visible('第3轮 · 旧版兼容')
  await idle()
  const third = (await calls()).at(-1).argv
  assert.ok(third.includes(resume) && third.includes('--force'))
  assert.ok(!third.includes('--model'))
  assert.ok(!third.some((arg) => arg.startsWith('--mode') || arg === '--stream-partial-output'))
  assert.equal((await calls()).length, 3)
  console.log(
    '✓ Restored model and mode, manual parameterized ID, refresh, legacy capability fallback and explicit resume',
  )

  await refresh('')
  await option('GPT-5.4').waitFor()
  await screenshot('models-dark')
  await option('GPT-5.4').click()
  await slider.press('End')
  await checkLevel('高')
  assert.equal(await model.getAttribute('value'), 'gpt-5.4-high')
  await screenshot('effort')
  await slider.press('Escape')
  await popup.waitFor({ state: 'hidden' })
  assert.ok(await model.evaluate((el) => document.activeElement === el))
  await model.click()
  await checkLevel('高')
  await clickEdge('left')
  await checkLevel('默认')
  assert.equal(await model.getAttribute('value'), 'gpt-5.4')
  await showList()
  await search.fill('gpt-5.4-low')
  await search.press('Enter')
  await popup.waitFor({ state: 'hidden' })
  assert.ok(await input.evaluate((el) => document.activeElement === el))
  assert.equal(await model.getAttribute('value'), 'gpt-5.4-low')
  assert.equal(await strength.innerText(), '低')
  await input.fill('/models')
  await input.press('Enter')
  await search.and(page.locator(':focus')).waitFor()
  assert.equal(await input.inputValue(), '')
  await search.press('Escape')
  await popup.waitFor({ state: 'hidden' })
  assert.equal(await model.getAttribute('value'), 'gpt-5.4-low')
  await narrowPickers(fixture, 'Cursor')
  await input.fill('/pl')
  await page.locator('.suggestions button').filter({ hasText: '/plan' }).waitFor()
  await input.press('Tab')
  assert.equal(await mode.getAttribute('value'), 'plan')
  assert.equal(await input.inputValue(), '')
  await app.evaluate(({ app, dialog }) => {
    app.agentFinishGate = new Promise((resolve) => {
      app.releaseAgent = resolve
    })
    app.beforeServiceDialog = dialog.showMessageBox
    dialog.showMessageBox = () =>
      new Promise((resolve) => {
        app.cancelStop = () => resolve({ response: 0 })
      })
  })
  await send('慢回复 先审核')
  await stop.waitFor()
  await input.fill('/ask 列出风险')
  await input.press('Alt+Enter')
  await visible('列出风险')
  await setMode('Agent')
  await model.press('ArrowDown')
  await option('Auto').click()
  await popup.waitFor({ state: 'hidden' })
  assert.equal(await strength.count(), 0)
  await send('再总结')
  await page.locator('.queueItems').getByText('再总结').waitFor()
  await input.fill('不能清空我的新草稿')
  await screenshot('queue')
  const count = (await calls()).length
  await button('管理服务').click()
  await button('停止服务').click()
  await visible('正在核对远端服务…')
  await app.evaluate(({ app }) => {
    app.releaseAgent()
    app.agentFinishGate = null
  })
  await idle()
  assert.equal(await button('加入队列').isDisabled(), true)
  await input.press('Enter')
  assert.equal(await input.inputValue(), '不能清空我的新草稿')
  assert.equal((await calls()).length, count)
  assert.equal(await button('移出队列').count(), 2)
  await app.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = app.beforeServiceDialog
    app.cancelStop()
  })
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
  await visible('已暂停')
  assert.equal((await calls()).length, 8)
  await button('立即发送').click()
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
  await visible('已暂停')
  await button('立即发送').waitFor()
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
  await button('OpenCode 模型').waitFor()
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

  // Explicit CLI defaults survive model discovery and follow-up turns.
  await open()
  await model.click()
  await option('跟随 CLI 默认').click()
  await popup.waitFor({ state: 'hidden' })
  assert.equal(await model.getAttribute('value'), '')
  await refresh('')
  assert.equal(await option('跟随 CLI 默认').getAttribute('aria-selected'), 'true')
  await search.press('Escape')
  await popup.waitFor({ state: 'hidden' })
  for (const turn of [1, 2]) {
    await send('使用 CLI 设置')
    await visible('第' + turn + '轮 · 使用 CLI 设置')
    await idle()
    assert.ok(!(await calls()).at(-1).argv.includes('--model'))
    assert.equal(await model.getAttribute('value'), '')
  }
  console.log('✓ Cursor preserves an explicit CLI default across discovery and follow-up turns')

  const priorCalls = await calls()
  const originalSession = priorCalls.at(-1).argv.find((arg) => arg.startsWith('--resume='))
  assert.ok(originalSession)
  await send('模拟等待')
  await visible('等待停止')
  await model.press('ArrowDown')
  await option('Composer 2').click()
  await popup.waitFor({ state: 'hidden' })
  const correction = '先停下，只解释刚才的改动'
  const draft = '保留这份后续草稿'
  const sent = transcript.locator('article.user').getByText(correction, { exact: true })
  await input.fill('/ask ' + correction)
  await input.press('Alt+Enter')
  const waiting = page.locator('.queueItems .waiting').filter({ hasText: correction })
  const sendNow = waiting.getByRole('button', { name: '停止并发送', exact: true })
  await sendNow.waitFor()
  await setMode('Agent')
  await model.press('ArrowDown')
  await option('Auto').click()
  await popup.waitFor({ state: 'hidden' })
  await input.fill(draft)
  assert.equal(await sent.count(), 0)
  assert.equal((await calls()).length, priorCalls.length + 1)
  await page.locator('footer.page').screenshot({
    path: path.join(output, 'cursor-stop-and-send.png'),
    scale: 'css',
    animations: 'disabled',
  })
  await sendNow.click()
  await visible('第4轮 · ' + correction)
  await idle()
  await transcript.getByText('已停止', { exact: true }).waitFor()
  assert.equal(await sent.count(), 1)
  assert.equal(await transcript.locator('article.user').getByText('模拟等待').count(), 1)
  assert.equal(await page.locator('.queueItems').count(), 0)
  assert.equal(await input.inputValue(), draft)
  const runs = (await calls()).slice(priorCalls.length).map(({ argv }) => argv)
  assert.deepEqual(
    runs.map((argv) => argv.at(-1)),
    ['模拟等待', correction],
  )
  assert.ok(runs.every((argv) => argv.includes(originalSession)))
  assert.ok(runs[1].includes('--mode=ask'))
  assert.equal(runs[1][runs[1].indexOf('--model') + 1], 'composer-2')
  console.log('✓ Cursor stops and sends one queued correction with its settings, keeping the draft')
}
