const assert = require('node:assert/strict')

module.exports = async function checkSessionUI({ page, input, button, output }) {
  const child = await page.evaluate(async () => {
    const res = await fetch('/api/session?directory=/work/demo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '排查重连', parentID: 'ses_demo' }),
    })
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
}
