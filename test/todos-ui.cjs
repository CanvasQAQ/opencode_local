const assert = require('node:assert/strict')

module.exports = async function checkTodos({ app, page, button, input, send, output }) {
  const create = (title) =>
    page.evaluate(async (title) => {
      const res = await fetch(
        '/api/session?directory=/work/demo&__oc=' + (await window.desktop.read()).state.route,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title }),
        },
      )
      return res.json()
    }, title)
  const a = await create('清单测试')
  const b = await create('另一份清单')
  const update = (todos, status) =>
    app.evaluate(({ app }, data) => app.setTodos('/work/demo', data.id, data.todos, data.status), {
      id: a.id,
      todos,
      status,
    })
  const toggle = page.locator('.todos > button')
  const list = page.getByRole('list', { name: '任务列表' })
  const row = (content, status = 'pending') => ({ content, status, priority: 'medium' })
  const tasks = [row('读取目录', 'completed'), row('核对入口', 'in_progress'), row('补充测试')]
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
  const transcript = page.locator('.transcript')

  // Deliver a stale GET after the first real SSE update.
  const path = '**/session/' + a.id + '/todo?*'
  const gate = Promise.withResolvers()
  const requested = page.waitForRequest(path)
  const response = page.waitForResponse(path)
  await page.route(
    path,
    async (route) => {
      await gate.promise
      await route.fulfill({ json: [row('过期快照')] })
    },
    { times: 1 },
  )
  await button(a.title).click()
  await requested
  await update(tasks)
  await toggle.getByText('核对入口').waitFor()
  gate.resolve()
  await (await response).finished()
  await send('滚动位置测试\n' + '测试内容\n\n'.repeat(40))
  await page.locator('article.assistant').filter({ hasText: '滚动位置测试' }).waitFor()
  await button('停止生成').waitFor({ state: 'hidden' })
  assert.match(await toggle.innerText(), /核对入口/)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await toggle.locator('.spin').count(), 0)

  await update(tasks, 'busy')
  await toggle.locator('.spin').waitFor()
  await input.fill('待发送')
  await input.press('Alt+Enter')
  await button('移出队列').waitFor()
  await page.locator('.composer input[type=file]').setInputFiles({
    name: 'draft.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('file'),
  })
  await button('draft.txt').waitFor()
  await input.fill('草稿保留')
  await input.evaluate((el) => el.setSelectionRange(1, 2))
  await update([...tasks, row('清理缓存', 'cancelled')])
  await toggle.getByText('1/4').waitFor()
  assert.ok(await focused(input))
  assert.deepEqual(await input.evaluate((el) => [el.selectionStart, el.selectionEnd]), [1, 2])
  await toggle.press('Enter')
  await list.waitFor()
  assert.deepEqual(await list.locator('li').allTextContents(), [
    '读取目录',
    '核对入口',
    '补充测试',
    '清理缓存',
  ])
  assert.equal(await list.getByRole('img', { name: '已取消' }).count(), 1)
  assert.doesNotMatch(await toggle.innerText(), /核对入口/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(
    await list.locator('.spin').evaluate((el) => getComputedStyle(el).animationName),
    'none',
  )
  await page.emulateMedia({ reducedMotion: null })

  await input.focus()
  await update(tasks.map((t) => row(t.content, 'completed')))
  await toggle.getByText('全部任务已完成').waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.ok(await focused(input))
  assert.equal(await input.inputValue(), '草稿保留')
  await button('draft.txt').click()
  await button('移出队列').click()
  await toggle.press('Space')
  await update([row('回看第一项', 'completed'), ...tasks.map((t) => row(t.content, 'completed'))])
  await list.getByText('回看第一项').waitFor()
  await list.press('Escape')
  assert.ok(await focused(toggle))

  const size = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const size = win.getSize()
    win.setSize(880, 600)
    return size
  })
  await button('文件').click()
  await page.locator('.inspector').waitFor()
  const long = '核对路径 ' + 'long-directory-name/'.repeat(6)
  const many = Array.from({ length: 45 }, (_, i) => row('检查第 ' + (i + 1) + ' 项'))
  many[32] = row(long, 'in_progress')
  await update(many)
  const text = toggle.getByText(long)
  await text.waitFor()
  assert.equal(await text.getAttribute('title'), long)
  assert.ok(await text.evaluate((el) => el.scrollWidth > el.clientWidth))
  assert.ok(await toggle.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await transcript.evaluate((el) => {
    el.scrollTop = 80
  })
  await toggle.click()
  await list.waitFor()
  assert.ok(await list.evaluate((el) => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth))
  const current = list.locator('[aria-current=step]')
  assert.ok(await current.evaluate((el) => el.offsetHeight > 40))
  many[32] = row(long, 'completed')
  many[8] = row('新的当前项', 'in_progress')
  await update(many)
  await current.getByText('新的当前项').waitFor()
  const box = await list.boundingBox()
  const active = await current.boundingBox()
  assert.ok(active.y >= box.y && active.y + active.height <= box.y + box.height)
  assert.equal(await transcript.evaluate((el) => el.scrollTop), 80)
  await input.fill('长权限请求')
  await button('其他发送方式').click()
  await button('追加指示').click()
  await button('允许一次').waitFor()
  await input.fill('排队中的消息')
  await input.press('Alt+Enter')
  await button('移出队列').waitFor()
  await page.locator('.composer input[type=file]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('notes'),
  })
  await button('notes.txt').waitFor()
  await input.fill('多行草稿\n'.repeat(12))
  await page.screenshot({
    path: require('node:path').join(output, 'composer-narrow.png'),
    scale: 'css',
  })
  const clipped = await page.evaluate(() =>
    ['.todos > button', '.todos ol', '.approval-content', '.approval-actions', '.toolbar'].filter(
      (selector) => {
        const box = document.querySelector(selector).getBoundingClientRect()
        return box.top < 0 || box.bottom > innerHeight || box.height < 24
      },
    ),
  )
  assert.deepEqual(clipped, [])
  await button('移出队列').click()
  await button('notes.txt').click()
  await input.fill('草稿保留')
  await button('拒绝').click()
  await button('停止生成').waitFor({ state: 'hidden' })
  await button('关闭面板').click()
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
    size,
  )

  await button(b.title).click()
  await toggle.getByText('待开始 · 确认变更').waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await update(tasks, 'idle')
  await button(a.title).click()
  await toggle.getByText('核对入口').waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await input.inputValue(), '草稿保留')
  await input.fill('')
  await toggle.click()
  await update([tasks[0], row('取消项', 'cancelled')])
  await toggle.getByText(/已取消 1 项/).waitFor()
  assert.equal(await toggle.locator('.todoCount').innerText(), '1/2')
  await toggle.focus()
  await update([])
  await toggle.waitFor({ state: 'detached' })
  assert.ok(await focused(input))
  console.log(
    '✓ Live tasks, stale snapshots, completion, readback, narrow scrolling and draft isolation',
  )
}
