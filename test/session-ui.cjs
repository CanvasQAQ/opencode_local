const assert = require('node:assert/strict')

module.exports = async function checkSessionUI({ page, input, button, option, output }) {
  const child = await page.evaluate(async () => {
    const res = await fetch(
      '/api/session?directory=/work/demo&__oc=' + (await window.desktop.read()).state.route,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '排查重连', parentID: 'ses_demo' }),
      },
    )
    return res.json()
  })
  const branch = button('更名测试 的子会话 (1)')
  await branch.waitFor()
  assert.equal(await button('排查重连').count(), 0)
  await branch.click()
  await button('排查重连').waitFor()
  await input.fill('保持草稿')
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (value) => {
      window.copiedID = value
    }
  })
  await button('排查重连').click({ button: 'right' })
  await page.screenshot({
    path: require('node:path').join(output, 'session-menu.png'),
    scale: 'css',
  })
  await button('复制会话 ID').click()
  await page.getByRole('status').filter({ hasText: '已复制会话 ID' }).waitFor()
  assert.equal(await page.evaluate(() => window.copiedID), child.id)
  assert.equal(await input.inputValue(), '保持草稿')
  assert.equal(await button('分支会话').getAttribute('aria-current'), 'page')
  await branch.click()
  const search = page.getByLabel('搜索会话', { exact: true })
  await search.fill(child.id)
  await button('排查重连').click()
  await button('返回父会话').click()
  await button('分支会话').click()
  assert.equal(await input.inputValue(), '保持草稿')
  await button('更名测试').press('Shift+F10')
  await button('引用到当前对话').click()
  await page.waitForFunction(() =>
    document.querySelector('textarea[aria-label="消息"]').value.includes('ses_demo'),
  )
  assert.match(await input.inputValue(), /保持草稿/)
  await input.fill('@')
  await page.locator('.suggestions button').filter({ hasText: 'README.md' }).waitFor()
  await input.press('Escape')
  await page.locator('.suggestions').waitFor({ state: 'hidden' })
  await input.fill('参考@重连')
  await page.locator('.suggestions button').filter({ hasText: child.id }).waitFor()
  await page.screenshot({
    path: require('node:path').join(output, 'session-mentions.png'),
    scale: 'css',
  })
  await input.press('Tab')
  assert.equal(await input.inputValue(), '参考' + child.id + ' ')
  await input.fill('参考，保留后文')
  await input.press('Home')
  await input.evaluate((el) => el.setSelectionRange(2, 2))
  await page.keyboard.insertText('@更名')
  await page.locator('.suggestions button').filter({ hasText: 'ses_demo' }).click()
  assert.equal(await input.inputValue(), '参考ses_demo，保留后文')
  await input.fill('请从 ses_demo 查找重连方案')
  const fetched = []
  const observe = (r) => {
    if (r.url().includes('/session/ses_demo/message')) fetched.push(r.url())
  }
  page.on('request', observe)
  const sent = page.waitForRequest((r) => r.url().includes('/prompt_async'))
  await input.press('Enter')
  const body = (await sent).postDataJSON()
  assert.equal(body.parts.length, 2)
  assert.deepEqual(body.parts[0], { type: 'text', text: '请从 ses_demo 查找重连方案' })
  assert.equal(body.parts[1].synthetic, true)
  assert.match(body.parts[1].text, /ses_demo/)
  assert.match(
    body.parts[1].text,
    /优先加载最相关的 Skill.*仅在没有可用的相关 Skill 时，才使用会话搜索工具.*允许使用 Shell/,
  )
  assert.match(body.parts[1].text, /127\.0\.0\.1:4096/)
  assert.doesNotMatch(JSON.stringify(body), /已有回复|你好|fixture-prefix|更名测试/)
  await button('停止生成').waitFor({ state: 'hidden' })
  page.off('request', observe)
  assert.deepEqual(fetched, [])
  console.log('✓ Nested sessions, context copy, caret mentions and ID-only cross-session lookup')

  const target = page.locator('.sessionLink[title$="' + child.id + '"]')
  const menu = page.getByRole('dialog', { name: '会话快捷操作' })
  const rightClick = () => target.click({ button: 'right' })
  const response = (method, path = '') =>
    page.waitForResponse(
      (r) =>
        r.request().method() === method &&
        new URL(r.url()).pathname === '/api/session/' + child.id + path,
    )
  const answer = (yes) =>
    page.evaluate((yes) => {
      const original = window.confirm
      window.confirm = (message) => {
        window.lastConfirmation = message
        window.confirm = original
        return yes
      }
    }, yes)
  await input.fill('保留当前草稿')
  await target.click()
  await button('OpenCode 模型').press('ArrowDown')
  await option('Fast').click()
  await input.fill('长任务')
  await input.press('Enter')
  await button('停止生成').waitFor()
  await button('分支会话').click()
  await rightClick()
  for (const name of ['分叉会话', '压缩上下文', '归档会话', '删除会话'])
    assert.equal(await button(name).isDisabled(), true)
  assert.equal(await button('重命名').isEnabled(), true)
  await page.keyboard.press('Escape')
  await target.click()
  await button('停止生成').click()
  await button('发送').waitFor()
  await input.fill('保留子会话草稿')
  await button('更名测试').click({ button: 'right' })
  await button('删除会话').click()
  await page.getByRole('alert').filter({ hasText: '未发送的内容' }).waitFor()
  assert.equal(await input.inputValue(), '保留子会话草稿')
  await button('关闭提示').click()
  await button('分支会话').click()
  await target.press('Shift+F10')
  await button('重命名').click()
  const name = page.getByLabel('会话名称', { exact: true })
  assert.equal(await name.inputValue(), child.title)
  await name.fill('重连策略')
  const rename = response('PATCH')
  await name.press('Enter')
  assert.deepEqual((await rename).request().postDataJSON(), { title: '重连策略' })
  await button('重连策略').waitFor()
  await rightClick()
  await answer(true)
  const summary = response('POST', '/summarize')
  await button('压缩上下文').click()
  assert.deepEqual((await summary).request().postDataJSON(), {
    modelID: 'fast',
    providerID: 'local',
    auto: false,
  })
  assert.ok(await page.evaluate((id) => window.lastConfirmation.includes(id), child.id))
  await rightClick()
  await button('归档会话').click()
  await target.waitFor({ state: 'detached' })
  await button('已归档').click()
  await rightClick()
  await button('恢复会话').click()
  await target.waitFor({ state: 'detached' })
  await button('已归档').click()
  await rightClick()
  const fork = response('POST', '/fork')
  await button('分叉会话').click()
  const created = await (await fork).json()
  const copy = page.locator('.sessionLink[title$="' + created.id + '"]')
  await copy.waitFor()
  for (const yes of [false, true]) {
    await answer(yes)
    await copy.click({ button: 'right' })
    await button('删除会话').click()
    await menu.waitFor({ state: 'hidden' })
    assert.ok(await page.evaluate((id) => window.lastConfirmation.includes(id), created.id))
    await copy.waitFor({ state: yes ? 'detached' : 'visible' })
  }
  assert.equal(await button('分支会话').getAttribute('aria-current'), 'page')
  assert.equal(await input.inputValue(), '保留当前草稿')
  await input.fill('')
  await target.click()
  assert.equal(await input.inputValue(), '保留子会话草稿')
  await input.fill('')
  await button('分支会话').click()
  console.log('✓ Right-click commands targeted the inactive child and preserved both drafts')
}
