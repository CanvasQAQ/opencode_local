const assert = require('node:assert/strict')

module.exports = async function checkReminders({ app, page, send, input, button }) {
  async function focus(value) {
    await app.evaluate(({ app, BrowserWindow }, value) => {
      app.lastNotification = null
      const win = BrowserWindow.getAllWindows()[0]
      if (value === null) delete win.isFocused
      else win.isFocused = () => value
    }, value)
  }
  const body = () => app.evaluate(({ app }) => app.lastNotification?.body)
  const idle = () => button('停止生成').waitFor({ state: 'hidden' })
  async function waitForNotification(text) {
    for (let i = 0; i < 50; i++) {
      if ((await body())?.startsWith(text)) return
      await page.waitForTimeout(100)
    }
    assert.fail('Expected ' + text + ', got ' + (await body()))
  }
  try {
    await focus(true)
    await send('测试流式消息')
    await page.getByText('收到：测试流式消息', { exact: true }).waitFor()
    await idle()
    await page.waitForTimeout(850)
    assert.equal(await body(), undefined)
    assert.equal(await page.locator('.feedback[data-kind=finished]').count(), 0)

    await send('请求审批')
    await button('允许一次').waitFor()
    await button('新建会话').click()
    await input.fill('切回审批时保留草稿')
    await waitForNotification('等待权限确认')
    assert.doesNotMatch(await body(), /README|示例会话/)
    assert.deepEqual(
      await app.evaluate(({ app }) => {
        app.lastNotification.emit('failed', {}, 'actions unavailable')
        return app.lastNotification.actions
      }),
      [],
    )
    await app.evaluate(({ app }) => app.lastNotification.emit('click'))
    await button('允许一次').click()
    await page.getByText('收到：once', { exact: true }).first().waitFor()
    await idle()
    await button('新建会话').click()
    assert.equal(await input.inputValue(), '切回审批时保留草稿')
    await input.fill('')
    await button('示例会话').click()

    await focus(true)
    await send('请求审批')
    await button('允许一次').waitFor()
    await page.waitForTimeout(1050)
    assert.equal(await body(), undefined)
    assert.equal(await page.locator('.feedback[data-kind=permission]').count(), 0)
    await button('拒绝').click()
    await idle()

    for (const [index, mode] of ['once', 'reject'].entries()) {
      await focus(false)
      await send('请求审批')
      await button('允许一次').waitFor()
      await waitForNotification('等待权限确认')
      const posted = page.waitForRequest(
        (r) => r.url().includes('/permission/') && r.method() === 'POST',
      )
      const buttons = await app.evaluate(({ app }, actionIndex) => {
        const note = app.lastNotification
        const labels = note.actions.map((a) => a.text)
        note.emit('close', { reason: 'timedOut' })
        note.emit('action', { actionIndex })
        note.emit('click')
        return labels
      }, index)
      assert.deepEqual(buttons, ['允许一次', '拒绝'])
      assert.deepEqual((await posted).postDataJSON(), { reply: mode })
      await idle()
      await waitForNotification('本轮对话已完成')
    }
    await focus(false)
    await send('请提问')
    await waitForNotification('等待选择')
    await app.evaluate(({ app }) => app.lastNotification.emit('click'))
    await focus(true)
    await page.getByRole('radio').first().check()
    await button('提交回答').click()
    await page.getByText('收到：中文', { exact: true }).first().waitFor()
    await idle()
    console.log(
      '✓ Silenced the visible conversation, opened a different session and handled native approval, rejection, question and completion events',
    )
  } finally {
    await focus(null)
  }
}
