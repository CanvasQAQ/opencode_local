const assert = require('node:assert/strict')

module.exports = async function checkComposer({ page, input, button, send, visible, output }) {
  const stop = button('停止生成')
  const resume = button('立即发送')
  const remove = button('移出队列')
  const sent = []
  const observe = (request) => {
    if (request.method() !== 'POST') return
    const path = new URL(request.url()).pathname
    if (path.endsWith('/prompt_async')) sent.push(request.postDataJSON().parts[0].text)
    if (path.endsWith('/abort')) sent.push('/abort')
  }
  const start = async (text = '长任务') => {
    await send(text)
    await stop.waitFor()
    await page.waitForFunction(
      () => document.querySelector('textarea[aria-label="消息"]').value === '',
    )
  }
  const finished = async (text) => {
    await visible('收到：' + text)
    await stop.waitFor({ state: 'hidden' })
    await button('发送').waitFor()
  }
  page.on('request', observe)
  try {
    // The fixture holds 长任务 indefinitely. Enter stages the message locally.
    await start()
    assert.equal(await button('加入队列').count(), 0)
    await input.fill('/review')
    await page.locator('.suggestions button').first().waitFor()
    await input.press('Alt+Enter')
    await remove.click()
    assert.equal(await input.inputValue(), '')
    const correction = '先停下，只检查这一个文件'
    const article = page.locator('article.user').getByText(correction, { exact: true })
    await send(correction)
    const row = page.locator('.queueItems .waiting').filter({ hasText: correction })
    await row.getByText('排队中').waitFor()
    await page.locator('footer.page').screenshot({
      path: require('node:path').join(output, 'composer-queued.png'),
      scale: 'css',
    })
    assert.deepEqual(sent, ['长任务'])
    assert.equal(await article.count(), 0)
    const abort = /\/abort\?/
    const hold = Promise.withResolvers()
    await page.route(
      abort,
      async (route) => {
        await hold.promise
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await row.getByRole('button', { name: '停止并发送' }).click()
      await row.getByText('正在停止…').waitFor()
      await input.fill('保留新草稿')
      assert.equal(await article.count(), 0)
      assert.equal(await stop.isDisabled(), true)
      assert.equal(await remove.isDisabled(), true)
    } finally {
      hold.resolve()
    }
    await finished(correction)
    assert.equal(await article.count(), 1)
    assert.equal(await input.inputValue(), '保留新草稿')
    assert.equal(await remove.count(), 0)
    assert.deepEqual(sent.splice(0), ['长任务', '/abort', correction])

    await start()
    await send('纠正后再处理')
    await input.fill('直接纠正')
    await input.press('Control+Enter')
    await visible('收到：直接纠正')
    await finished('纠正后再处理')
    assert.deepEqual(sent.splice(0), ['长任务', '/abort', '直接纠正', '纠正后再处理'])
    assert.deepEqual(
      await page
        .locator('article.user')
        .getByText(/^(直接纠正|纠正后再处理)$/)
        .allTextContents(),
      ['直接纠正', '纠正后再处理'],
    )

    // A non-interrupting follow-up remains available for OpenCode.
    await start()
    await input.fill('点击追加')
    await button('其他发送方式').click()
    await button('追加指示').click()
    await finished('点击追加')
    assert.deepEqual(sent.splice(0), ['长任务', '点击追加'])
    await start('/review 等待追加')
    await input.fill('命令中途追加')
    await button('其他发送方式').press('ArrowDown')
    await button('追加指示').press('Enter')
    await finished('命令中途追加')
    assert.deepEqual(sent.splice(0), ['命令中途追加'])

    // The question and the approval provide two deterministic idle boundaries.
    await start('请提问')
    await page.getByRole('radio').first().check()
    await input.fill('请求审批')
    await input.press('Alt+Enter')
    await remove.waitFor()
    await input.fill('队列第二条')
    await button('加入队列').click()
    await remove.nth(1).waitFor()
    assert.deepEqual(sent.splice(0), ['请提问'])
    await button('提交回答').click()
    await button('允许一次').waitFor()
    assert.deepEqual(sent.splice(0), ['请求审批'])
    await button('允许一次').click()
    await finished('队列第二条')
    assert.deepEqual(sent.splice(0), ['队列第二条'])

    await start()
    await input.fill('暂停保留')
    await button('加入队列').click()
    await input.fill('放弃发送')
    await input.press('Alt+Enter')
    await input.fill('保留草稿')
    await remove.nth(1).click()
    await input.fill('优先处理这条')
    await input.press('Enter')
    await input.fill('保留草稿')
    assert.equal(await input.inputValue(), '保留草稿')
    await page.locator('footer.page').screenshot({
      path: require('node:path').join(output, 'composer-running.png'),
      scale: 'css',
    })
    await stop.click()
    await button('发送').waitFor()
    await button('继续发送队列').waitFor()
    await resume.nth(1).click()
    await finished('优先处理这条')
    await resume.waitFor()
    assert.equal(await input.inputValue(), '保留草稿')
    await input.press('Shift+Enter')
    assert.equal(await input.inputValue(), '保留草稿\n')
    await input.press('Enter')
    await finished('保留草稿')
    await button('更名测试').click()
    await resume.waitFor({ state: 'hidden' })
    await button('分支会话').click()
    await resume.waitFor()
    assert.deepEqual(sent.splice(0), ['长任务', '/abort', '优先处理这条', '保留草稿'])
    await resume.click()
    await finished('暂停保留')
    await input.fill('空闲快捷发送')
    await input.press('Alt+Enter')
    await finished('空闲快捷发送')
    assert.deepEqual(sent, ['暂停保留', '空闲快捷发送'])
    assert.equal(await remove.count(), 0)
    assert.equal(await input.inputValue(), '')
    assert.equal(await button('分支会话').getAttribute('aria-current'), 'page')
    console.log('✓ Sent follow-ups mid-run, queued in order and resumed only on explicit request')
  } finally {
    page.off('request', observe)
  }
}
