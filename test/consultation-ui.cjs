const assert = require('node:assert/strict')
const path = require('node:path')

module.exports = async function checkConsultation({
  app,
  page,
  button,
  input,
  send,
  visible,
  output,
}) {
  const { a, b } = await page.evaluate(async () => {
    async function api(url, body, method = 'POST') {
      const res = await fetch(
        '/api' + url + '?directory=/work/demo&__oc=' + (await window.desktop.read()).state.route,
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      if (!res.ok) throw Error('Fixture setup failed')
      return res.status === 204 ? null : res.json()
    }
    const a = await api('/session', { title: '本次任务' })
    const b = await api('/session', { title: '订单约定' })
    await api('/session', { title: b.title, parentID: a.id })
    const old = await api('/session', { title: '过期约定' })
    await api('/session/' + old.id, { time: { archived: Date.now() } }, 'PATCH')
    await api('/session/' + b.id + '/prompt_async', {
      parts: [{ type: 'text', text: 'B 原文 21 天' }],
    })
    return { a, b }
  })
  const open = button('询问其他会话')
  const popup = page.getByRole('dialog', { name: '选择要询问的会话' })
  const search = popup.getByLabel('搜索本项目会话')
  const stop = button('停止生成')
  await button(a.title).click()
  await send('A 当前要核实订单')
  await visible('收到：A 当前要核实订单')
  await stop.waitFor({ state: 'hidden' })
  const attach = button('添加附件')
  assert.equal(await open.innerText(), '')
  const box = await open.boundingBox()
  const paperclip = await attach.boundingBox()
  assert.equal(box.width, paperclip.width)
  assert.equal(box.height, paperclip.height)
  assert.ok(box.x >= paperclip.x + paperclip.width && box.x - paperclip.x - paperclip.width <= 10)
  await page.mouse.move(10, 10)
  await page.locator('footer.page').screenshot({
    path: path.join(output, 'consultation-composer.png'),
    scale: 'css',
  })
  const tip = page.getByRole('tooltip', { name: '询问其他会话' })
  await open.hover()
  await tip.waitFor()
  await page.mouse.move(10, 10)
  await attach.focus()
  await page.keyboard.press('Tab')
  await tip.waitFor()
  await input.focus()
  await tip.waitFor({ state: 'hidden' })
  await page.evaluate(async (id) => {
    await fetch(
      '/api/session/' +
        id +
        '/prompt_async?directory=/work/demo&__oc=' +
        (await window.desktop.read()).state.route,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parts: [{ type: 'text', text: '长任务' }] }),
      },
    )
  }, b.id)

  const calls = []
  const writes = []
  const capture = (req) => {
    if (req.method() === 'GET') return
    const url = new URL(req.url())
    if ([a, b].some((s) => url.pathname.startsWith('/api/session/' + s.id + '/')))
      writes.push({ path: url.pathname, body: req.postDataJSON() })
  }
  page.on('request', capture)
  const pattern = /\/api\/session\/ses_[^/]+\/message\?/
  let count = 0,
    goal = 6,
    hold
  await page.route(pattern, async (route) => {
    const req = route.request()
    if (req.method() !== 'POST') return route.continue()
    const body = req.postDataJSON()
    calls.push(body)
    const sessionID = new URL(req.url()).pathname.split('/')[3]
    const [, kind, nonce] = body.parts.at(-1).text.match(/<<<(ASK|ANSWER)_([a-f0-9]+)>>>/)
    const result = kind === 'ANSWER' ? 'ANSWER' : count >= goal ? 'DONE' : 'ASK'
    const content =
      result === 'ANSWER'
        ? '有效期答复 ' + ++count
        : result === 'ASK'
          ? '订单条件 ' + (count + 1) + '？'
          : '资料已足够'
    const id = 'msg_mock' + calls.length
    if (hold) await hold.promise
    await route.fulfill({
      json: {
        info: {
          id,
          sessionID,
          parentID: body.messageID,
          role: 'assistant',
          time: { completed: Date.now() },
          finish: 'stop',
        },
        parts: [
          {
            type: 'text',
            sessionID,
            messageID: id,
            text: '<<<' + result + '_' + nonce + '>>>' + content + '<<<END_' + nonce + '>>>',
          },
        ],
      },
    })
  })
  try {
    const secret = '私有未发送的草稿'
    await input.fill(secret)
    await page.locator('.composer input[type=file]').setInputFiles({
      name: '未发送附件.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('never-send'),
    })
    const chip = button('未发送附件.txt')
    await chip.waitFor()
    await open.click()
    await search.waitFor()
    assert.equal(await button('询问本次任务').count(), 0)
    assert.equal(await button('询问过期约定').count(), 0)
    await search.fill('订单约定')
    assert.equal(await button('询问订单约定').count(), 2)
    await popup.getByText('运行中').waitFor()
    assert.ok((await popup.boundingBox()).y < (await open.boundingBox()).y)
    await page.screenshot({ path: path.join(output, 'consultation-picker.png'), scale: 'css' })
    await search.press('Escape')
    await popup.waitFor({ state: 'hidden' })
    async function ask() {
      await open.click()
      await search.fill(b.id)
      await search.press('ArrowDown')
      await page.keyboard.press('Enter')
      await popup.waitFor({ state: 'hidden' })
    }
    await ask()
    await visible('已沟通 5 轮，是否继续？')
    await page.screenshot({ path: path.join(output, 'consultation-paused.png'), scale: 'css' })
    assert.equal(calls.length, 10)
    assert.equal(writes.length, 0)
    assert.equal(
      await page
        .locator('.sessions')
        .getByText(/临时询问/)
        .count(),
      0,
    )
    assert.equal(await input.inputValue(), secret)
    await button('继续').click()
    const records = page.locator('.transcript .consultRecord')
    await records.first().waitFor()
    await stop.waitFor({ state: 'hidden' })
    assert.equal(calls.length, 13)
    for (const [i, body] of calls.entries()) {
      assert.deepEqual(body.tools, { '*': false })
      assert.equal(JSON.stringify(body).includes('B 原文'), i % 2 === 1)
      assert.equal(JSON.stringify(body).includes('A 当前'), i % 2 === 0)
      assert.doesNotMatch(JSON.stringify(body), /长任务/)
    }
    assert.equal(writes.length, 1)
    assert.equal(writes[0].path, '/api/session/' + a.id + '/prompt_async')
    assert.equal(writes[0].body.parts[1].metadata.localConsultation.rounds.length, 6)
    assert.doesNotMatch(JSON.stringify(writes), /B 原文|<<<|未发送|never-send/)
    assert.doesNotMatch(JSON.stringify(calls), /未发送|never-send/)
    assert.equal(await input.inputValue(), secret)
    await chip.waitFor()
    await button(b.title).click()
    await button(a.title).click()
    assert.equal(await input.inputValue(), secret)
    await chip.click()
    await input.fill('')
    await input.press('ArrowUp')
    assert.equal(await input.inputValue(), 'A 当前要核实订单')
    assert.equal(await records.locator('dd').first().isVisible(), false)
    await records.locator('summary').click()
    await visible('有效期答复 6')
    await page.screenshot({ path: path.join(output, 'consultation-record.png'), scale: 'css' })
    assert.doesNotMatch(await page.locator('body').innerText(), /<<<|B 原文/)
    await records.locator('summary').click()

    // A's in-progress task and queue have priority. Ending the consultation
    // never aborts either original session or consumes the queued prompt.
    count = 0
    await send('长任务')
    await stop.waitFor()
    await input.fill('队列中的消息')
    await input.press('Alt+Enter')
    await button('移出队列').waitFor()
    await ask()
    await visible('已沟通 5 轮，是否继续？')
    await button('结束').click()
    await button('取消投递').waitFor()
    assert.equal(writes.length, 2)
    await button('移出队列').click()
    await input.fill('A 新的任务')
    await button('其他发送方式').click()
    await button('追加指示').click()
    await visible('收到：A 新的任务')
    await button('仍然发送').waitFor()
    assert.equal(writes.length, 3)
    await button('仍然发送').click()
    await records.nth(1).waitFor()
    assert.equal(writes[3].body.parts[1].metadata.localConsultation.rounds.length, 5)
    await stop.waitFor({ state: 'hidden' })

    hold = Promise.withResolvers()
    const planned = page.waitForRequest((r) => r.method() === 'POST' && pattern.test(r.url()))
    await ask()
    await planned
    await button(b.title).click()
    hold.resolve()
    await button(a.title).click()
    await button('恢复询问').waitFor()
    await button('关闭询问状态').click()
    assert.equal(writes.length, 4)

    // Drop the tunnel while a temporary prompt is running. On reconnect its
    // verified ID is cleaned up, but the interrupted inquiry is never resent.
    hold = Promise.withResolvers()
    const inflight = page.waitForRequest((r) => r.method() === 'POST' && pattern.test(r.url()))
    await ask()
    const pathOfTurn = new URL((await inflight).url()).pathname.replace(/\/message$/, '')
    const removed = page.waitForResponse(
      (r) =>
        r.request().method() === 'DELETE' && new URL(r.url()).pathname === pathOfTurn && r.ok(),
    )
    await app.evaluate(({ app }) => app.testDrop())
    await page.getByText('连接中断，正在重新连接…').first().waitFor()
    hold.resolve()
    await removed
    await button('恢复询问').waitFor()
    await button('关闭询问状态').click()
    assert.equal(writes.length, 4)
    assert.ok(writes.every((w) => w.path === '/api/session/' + a.id + '/prompt_async'))
    assert.match(await button(b.title).getAttribute('aria-description'), /运行中/)
    assert.equal(await button(b.title).locator('.spin, [aria-label="运行中"]').count(), 0)
    console.log(
      '✓ Consulted a busy session, paused at five, preserved draft and files, guarded delivery on task and session changes',
    )
  } finally {
    hold?.resolve()
    await page.unroute(pattern)
    page.off('request', capture)
  }
}
