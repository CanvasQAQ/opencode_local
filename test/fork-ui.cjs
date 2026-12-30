'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')

module.exports = async function checkFork({ app, page, button, send, visible, output }) {
  const source = '分叉来源'
  const branch = '完整分支'
  const note = '我再核对一下导出的名称。'
  const thought = '检查入口文件的导出声明。'
  const transcript = page.locator('.transcript')
  const answer = transcript.getByText(/文件中没有默认导出/)
  const active = (title) => button(title).and(page.locator('[aria-current="page"]')).waitFor()
  const paint = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
  await app.evaluate(({ app }, title) => {
    app.fixtures.get('test.example').fixture.addSession('/work/demo', { title })
  }, source)
  await button(source).click()
  await send('这个项目的入口文件导出了什么？')
  await answer.waitFor()
  await button('停止生成').waitFor({ state: 'hidden' })

  async function fork(title) {
    await app.evaluate(({ app }, title) => {
      app.fork = app.fixtures.get('test.example').fixture.pauseNextFork(title)
    }, title)
    await button('会话操作').click()
    await button('分叉会话').click()
    await button(title).waitFor()
    const { sessionID, messages } = await app.evaluate(({ app }) => ({
      sessionID: app.fork.sessionID,
      messages: app.fork.messages,
    }))
    // The old session may remain mounted. Watch only the copied message IDs,
    // including any short-lived content that disappears before the next assertion.
    await page.evaluate((ids) => {
      window.earlyFork = []
      window.forkObserver = new MutationObserver(() => {
        if (window.earlyFork.length) return
        for (const node of document.querySelectorAll('.transcript article[data-message]'))
          if (ids.includes(node.dataset.message) && node.innerText)
            window.earlyFork.push(node.innerText)
      })
      window.forkObserver.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    }, messages)
    return sessionID
  }
  async function checkHidden() {
    await paint()
    assert.deepEqual(await page.evaluate(() => window.earlyFork), [])
  }
  async function releaseHistory() {
    await page.evaluate(() => window.forkObserver.disconnect())
    await app.evaluate(({ app }) => app.fork.history.resolve())
  }

  const id = await fork(branch)
  const reading = page.waitForRequest(
    (r) => new URL(r.url()).pathname === '/api/session/' + id + '/message',
  )
  await app.evaluate(({ app }) => app.fork.post.resolve())
  await reading
  await checkHidden()
  await releaseHistory()
  await active(branch)
  await answer.waitFor()
  await app.evaluate(({ app }) => app.fork.last())
  await paint()
  assert.equal(await transcript.getByText(note).count(), 0)
  assert.equal(await transcript.getByText(thought).count(), 0)
  await page.screenshot({ path: path.join(output, 'fork-ready.png'), scale: 'css' })
  await transcript.locator('.turnActivity > summary').click()
  await visible(note)
  await transcript.locator('.reasoning > summary').click()
  await visible(thought)
  // No idle or history refresh until this live event is visible.
  await send('长任务')
  await button('停止生成').waitFor()
  const step = (data) =>
    app.evaluate(
      ({ app }, { id, data }) => {
        app.fixtures.get('test.example').fixture.assistantStep('/work/demo', id, data)
      },
      { id, data },
    )
  await step({ start: true, parts: [{ type: 'text', text: '分支实时回复' }] })
  await visible('分支实时回复')
  await step({ finish: 'stop', status: 'idle' })
  await button('停止生成').waitFor({ state: 'hidden' })

  await button(source).click()
  await fork('手动打开的分支')
  await button('手动打开的分支').click()
  await checkHidden()
  await button(branch).click()
  await active(branch)
  const posted = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/fork'))
  await app.evaluate(({ app }) => {
    app.fork.last()
    app.fork.post.resolve()
  })
  await posted
  await releaseHistory()
  await paint()
  assert.equal(await button(branch).getAttribute('aria-current'), 'page')
  await visible('分支实时回复')

  await button(source).click()
  const failed = await fork('重试分支')
  await button('重试分支').click()
  await visible('正在分叉会话…')
  await page.route(
    (url) => url.pathname === '/api/session/' + failed + '/message',
    (route) => route.fulfill({ status: 500 }),
    { times: 1 },
  )
  await app.evaluate(({ app }) => app.fork.post.resolve())
  await button('重新读取分支记录').waitFor()
  await checkHidden()
  await releaseHistory()
  await button('重新读取分支记录').click()
  await answer.waitFor()
  await app.evaluate(({ app }) => app.fork.last())
  assert.equal(await transcript.getByText(note).count(), 0)
  assert.equal(await page.getByRole('alert').count(), 0)
  console.log('✓ Forks showed settled history once, kept live updates and respected navigation')
}
