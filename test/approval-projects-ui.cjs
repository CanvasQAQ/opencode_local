'use strict'
const assert = require('node:assert/strict')
const { waitForDesktop } = require('./navigation.cjs')

module.exports = async function checkApprovalProjects({
  app,
  page,
  button,
  input,
  send,
  shield,
  approvalSwitch,
  history,
  openApproval,
  choose,
}) {
  const exact = { exact: true }
  const other = button('other')
  const start = await app.evaluate(({ app }) => app.requests.length)
  const background = async (command) => {
    const posted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/permission/'),
    )
    const id = await app.evaluate(
      ({ app }, command) =>
        app.fixtures.get('test.example').fixture.askCommand('/work/demo', 'ses_demo', command),
      command,
    )
    const response = await posted
    assert.ok(response.ok())
    assert.equal(new URL(response.url()).pathname, '/api/permission/' + id + '/reply')
    assert.deepEqual(response.request().postDataJSON(), { reply: 'once' })
    assert.equal(await other.getAttribute('aria-current'), 'location')
    return id
  }

  await button('添加项目').click()
  await page.getByLabel('项目路径', exact).fill('/work/other')
  await button('打开此目录').click()
  await page.getByText('暂无会话', exact).waitFor()
  await waitForDesktop(
    page,
    async () => (await window.desktop.read()).profiles[0].workspace.directory === '/work/other',
  )
  assert.equal(await shield.getAttribute('data-enabled'), 'false')
  await input.fill('切换项目后保留草稿')
  const first = await background('git status --branch')
  assert.equal(await input.inputValue(), '切换项目后保留草稿')

  await shield.click()
  assert.equal(await approvalSwitch.isChecked(), false)
  await approvalSwitch.click()
  await page.getByRole('switch', { name: '自动批准', checked: true }).waitFor()
  await page.keyboard.press('Escape')
  // Both projects are enabled. Only demo trusts this command prefix.
  await send('未匹配命令')
  await button('添加快速规则').waitFor()
  const second = await background('example-tool check --background')
  await button('拒绝').click()
  await page.getByText('收到：reject', exact).waitFor()
  await button('停止生成').waitFor({ state: 'hidden' })
  await shield.click()
  assert.equal(await approvalSwitch.isChecked(), true)
  await button('批准记录').click()
  await history.getByText('本项目暂无批准记录').waitFor()
  await button('关闭窗口').click()

  // Restore the empty fixture project used later by the main UI suite.
  await button('会话操作').click()
  await button('删除会话').click()
  await page.getByText('暂无会话', exact).waitFor()
  await button('示例会话').click()
  await waitForDesktop(page, async () => {
    const { workspace } = (await window.desktop.read()).profiles[0]
    return workspace.directory === '/work/demo' && workspace.sessionID === 'ses_demo'
  })
  assert.equal(await shield.getAttribute('data-enabled'), 'true')
  await shield.click()
  await button('批准记录').click()
  for (const command of [
    'sample-tool check --file b · git status --short',
    'git status --branch',
    'example-tool check --background',
  ])
    await history.getByText(command, exact).waitFor()
  await button('关闭窗口').click()

  // Leaving the project isn't a change to its selected session.
  await openApproval()
  await choose('生效范围', '当前会话及子会话')
  await button('保存规则').click()
  await other.click({ modifiers: ['ControlOrMeta'] })
  await page.getByText('暂无会话', exact).waitFor()
  const third = await background('example-tool check --session')
  await button('示例会话').click()
  assert.match(await shield.getAttribute('aria-description'), /当前会话及子会话/)
  await other.click({ button: 'right' })
  await button('移除项目').click()
  await other.waitFor({ state: 'detached' })
  const replies = await app.evaluate(
    ({ app }, start) =>
      app.requests
        .slice(start)
        .filter((r) => r.method === 'POST' && r.path.startsWith('/permission/'))
        .map((r) => [r.directory, r.path, r.body.reply]),
    start,
  )
  assert.deepEqual(
    replies.slice(0, 2),
    [first, second].map((id) => ['/work/demo', '/permission/' + id + '/reply', 'once']),
  )
  assert.equal(replies.length, 4)
  assert.equal(replies[2][0], '/work/other')
  assert.equal(replies[2][2], 'reject')
  assert.deepEqual(replies[3], ['/work/demo', '/permission/' + third + '/reply', 'once'])

  // A fresh SSH connection must never inherit the previous authorization.
  await app.evaluate(({ app }) => app.testDrop())
  await page.getByText('连接中断，正在重新连接…').first().waitFor()
  await waitForDesktop(page, async () => (await window.desktop.read()).state.phase === 'online')
  await shield.click()
  assert.equal(await approvalSwitch.isChecked(), false)
  await approvalSwitch.click()
  await page.getByRole('switch', { name: '自动批准', checked: true }).waitFor()
  await page.keyboard.press('Escape')
  console.log('✓ Kept project and session approvals isolated in the background, reset on reconnect')
}
