'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

module.exports = async function checkActivity({ app, page, button, input, send, output }) {
  const id = await app.evaluate(({ app }) =>
    app.fixtures.get('test.example').fixture.addSession('/work/demo', { title: '检查执行进度' }),
  )
  await button('检查执行进度').click()
  const step = (data) =>
    app.evaluate(
      ({ app }, { id, data }) => {
        app.fixtures.get('test.example').fixture.assistantStep('/work/demo', id, data)
      },
      { id, data },
    )
  const transcript = page.locator('.transcript')
  const turn = transcript.locator('article.assistant').last()
  const summary = turn.locator('.turnActivity > summary')
  const tools = turn.locator('.tool')
  const stop = button('停止生成')
  const spins = page.locator('.transcript .spin, .todos .spin')
  const shot = (name) =>
    page.screenshot({ path: path.join(output, 'activity-' + name + '.png'), scale: 'css' })
  const text = (text) => ({ type: 'text', text })
  const read = (status) => ({
    type: 'tool',
    tool: 'read',
    state: { status, input: { filePath: 'src/index.js' } },
  })
  const shell = (status) => ({
    type: 'tool',
    tool: 'bash',
    state: { status, input: { command: 'npm test' } },
  })
  const note = text('我先检查入口文件。')
  const thought = { type: 'reasoning', text: '核对导出的名称。' }
  const order = async (before, after) => {
    const a = await before.boundingBox()
    const b = await after.boundingBox()
    assert.ok(a.y + a.height <= b.y)
  }

  await send('长任务')
  await stop.waitFor()
  await transcript.locator('.running .spin').waitFor()
  await step({ start: true, parts: [thought] })
  await summary.filter({ hasText: '正在思考' }).waitFor()
  await summary.press('Enter')
  await turn.getByText(thought.text).waitFor()
  await step({ parts: [thought, note, read('running'), shell('running')] })
  await summary.filter({ hasText: '2 项并行' }).waitFor()
  assert.ok(await turn.getByText(thought.text).isVisible())
  assert.equal(await spins.count(), 1)
  await order(turn.getByText(note.text), summary)
  await summary.press('Space')
  await input.focus()
  await shot('parallel')
  const size = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const size = win.getSize()
    win.setSize(880, 600)
    return size
  })
  await setting(button, '深色')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button('文件').click()
  await page.locator('.inspector').waitFor()
  assert.ok(await transcript.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.equal(await spins.evaluate((el) => getComputedStyle(el).animationName), 'none')
  await shot('narrow-dark')
  await button('关闭面板').click()
  await page.emulateMedia({ reducedMotion: null })
  await setting(button, '浅色')
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
    size,
  )
  await step({ status: 'retry' })
  await summary.filter({ hasText: '服务端正在重试' }).waitFor()
  assert.equal(await spins.count(), 1)
  await step({
    parts: [thought, note, read('completed'), shell('error')],
    finish: 'tool-calls',
    status: 'busy',
  })
  await summary.filter({ hasText: '正在处理' }).waitFor()
  assert.match(await summary.innerText(), /1 次失败/)
  assert.ok(await turn.getByText(note.text).isVisible())
  const update = text('第一次测试没有通过，我再检查配置。')
  await app.evaluate(
    ({ app }, id) =>
      app.setTodos('/work/demo', id, [{ content: '核对配置', status: 'in_progress' }]),
    id,
  )
  await step({ start: true, parts: [update, read('running')] })
  await summary.filter({ hasText: '正在读取文件' }).waitFor()
  await order(turn.getByText(note.text), turn.getByText(update.text))
  await order(turn.getByText(update.text), summary)
  assert.equal(await spins.count(), 1)
  await shot('steps')
  await step({ parts: [update, read('completed')], finish: 'tool-calls' })
  await step({ start: true, parts: [text('已定位到配置问题。')] })
  await summary.filter({ hasText: '正在生成回复' }).waitFor()
  await order(turn.getByText('已定位到配置问题。'), summary)
  await step({ finish: 'stop' })
  await summary.filter({ hasText: '执行过程' }).waitFor()
  assert.equal(await spins.count(), 0)
  assert.doesNotMatch(await turn.innerText(), /先检查入口|再检查配置/)
  await order(summary, turn.getByText('已定位到配置问题。'))
  await step({ status: 'idle' })
  await stop.waitFor({ state: 'hidden' })

  await send('组合请求')
  await button('允许一次').waitFor()
  await summary.filter({ hasText: '等待审批' }).waitFor()
  assert.doesNotMatch(await transcript.innerText(), /sample-tool/)
  await summary.press('Enter')
  assert.match(await tools.innerText(), /等待中/)
  assert.equal(await spins.count(), 0)
  await shot('approval')
  await button('拒绝').click()
  await stop.waitFor({ state: 'hidden' })
  await send('请提问')
  await button('提交回答').waitFor()
  assert.equal(await spins.count(), 0)
  await button('拒绝').click()
  await stop.waitFor({ state: 'hidden' })
  await send('长任务')
  await stop.waitFor()
  await step({ start: true, parts: [note, shell('running')] })
  await summary.filter({ hasText: '正在执行命令' }).waitFor()
  await summary.press('Enter')
  await input.fill('保留我的草稿')
  await step({ error: { name: 'MessageAbortedError' } })
  await turn.getByText('已停止', { exact: true }).last().waitFor()
  assert.equal(await spins.count(), 0)
  assert.match(await tools.innerText(), /已停止/)
  assert.ok(await turn.getByText(note.text).isVisible())
  assert.doesNotMatch(await turn.innerText(), /MessageAbortedError|运行中/)
  await step({ status: 'idle' })
  await stop.waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), '保留我的草稿')
  await send('长任务')
  await stop.waitFor()
  const result = {
    ...read('completed'),
    state: {
      ...read('completed').state,
      output: '每一行都是工具的输出。\n'.repeat(60),
    },
  }
  const reads = Array.from({ length: 6 }, () => read('completed'))
  await step({ start: true, parts: [note, result, ...reads, shell('running')] })
  await summary.filter({ hasText: '正在执行命令' }).waitFor()
  await summary.press('Enter')
  const file = tools.first().locator('summary')
  await file.press('Enter')
  const outputBlock = tools.first().locator('pre').last()
  await outputBlock.evaluate((node) => {
    node.scrollTop = 120
  })
  await transcript.evaluate((el) => {
    const tool = el.querySelector('article[data-active] .tool')
    el.scrollTop += tool.getBoundingClientRect().top - el.getBoundingClientRect().top - 80
  })
  await page.waitForFunction(() => {
    const el = document.querySelector('.transcript')
    return el.scrollHeight - el.scrollTop - el.clientHeight > 90
  })
  const top = (await file.boundingBox()).y
  const fixed = async () => {
    assert.ok(
      Math.abs((await file.boundingBox()).y - top) < 2,
      'Reading a tool should keep it in place',
    )
    assert.equal(await outputBlock.evaluate((el) => el.scrollTop), 120)
  }
  await step({ parts: [note, result, ...reads, shell('completed')], finish: 'tool-calls' })
  await step({ start: true, parts: [text('以下是检查结果。\n\n' + '说明一段。\n\n'.repeat(36))] })
  await summary.filter({ hasText: '正在生成回复' }).waitFor()
  await fixed()
  await step({ finish: 'stop', status: 'idle' })
  await stop.waitFor({ state: 'hidden' })
  await fixed()
  await summary.press('Space')
  await turn.getByText(/以下是检查结果/).waitFor()
  console.log('✓ Ordered tool groups, live prose, retry, approval, questions, completion and abort')
}
