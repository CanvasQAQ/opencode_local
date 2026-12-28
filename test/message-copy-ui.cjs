const assert = require('node:assert/strict')
const path = require('node:path')

module.exports = async function checkMessageCopy({ page, button, input, send, output }) {
  await send('这个项目的入口文件导出了什么？')
  const reply = page.locator('article.assistant').filter({ hasText: '文件中没有默认导出' })
  await reply.waitFor()
  await button('停止生成').waitFor({ state: 'hidden' })
  const activity = reply.locator('details.turnActivity > summary')
  assert.match(await activity.innerText(), /执行过程.*2 次调用/s)
  assert.doesNotMatch(
    await page.locator('.transcript').innerText(),
    /已思考|我再核对|rg -n export|read src/,
  )
  assert.equal(await reply.getByRole('button', { name: '管理消息' }).count(), 1)
  await page.screenshot({ path: path.join(output, 'opencode-compact.png'), scale: 'css' })
  await activity.press('Enter')
  await reply.getByText('我再核对一下导出的名称。').waitFor()
  const calls = reply.locator('.turnActivity .tool')
  assert.equal(await calls.count(), 2)
  assert.match(await calls.first().innerText(), /read.*src\/index\.js/)
  assert.match(await calls.last().innerText(), /rg -n export/)
  await page.screenshot({ path: path.join(output, 'opencode-trace.png'), scale: 'css' })
  const summary = reply.locator('details.reasoning > summary')
  await summary.waitFor()
  assert.equal(await summary.innerText(), '已思考')
  const arrow = summary.locator('.disclosureArrow')
  const direction = () => arrow.evaluate((el) => getComputedStyle(el).transform)
  assert.equal(await direction(), 'none')
  await summary.press('Enter')
  await reply.getByText('检查入口文件的导出声明。').waitFor()
  assert.notEqual(await direction(), 'none')
  await summary.press('Space')
  assert.equal(await summary.evaluate((el) => document.activeElement === el), true)
  assert.equal(await direction(), 'none')
  await activity.press('Space')
  assert.equal(await summary.isVisible(), false)
  assert.equal(await reply.getByText(/文件中没有默认导出/).isVisible(), true)
  const js = 'const text = "<tag> & 中文"\nif (text) {\n  console.log(text)\n}'
  const sample = [
    '复制片段测试 `git status --short`',
    '',
    ...Array.from({ length: 36 }, (_, i) => '- 第 ' + (i + 1) + ' 行'),
    '',
    '| 文件 | 内容 |',
    '| --- | --- |',
    '| [入口](src/index.js#L1) | `a & b` |',
    '| 第二行 | **值** |',
    '',
    '```js',
    js,
    '```',
    '',
    '<details><summary>▶ 思考过程</summary>',
    ...Array.from({ length: 40 }, (_, i) => '- 示例内容 ' + i),
    '</details>',
    '',
    '<details><summary>▾ **Thinking**</summary>正文</details>',
    '',
    '<details><summary>`▶ 思考示例`</summary>保留行内代码</details>',
  ].join('\n')
  await send(sample)
  const message = page.locator('article.assistant').filter({ hasText: '复制片段测试' })
  const copy = (name) => message.getByRole('button', { name, exact: true })
  await copy('复制表格').waitFor()
  await button('停止生成').waitFor({ state: 'hidden' })
  await input.fill('复制后保留草稿')
  await page.evaluate(() => {
    const { write, writeText } = navigator.clipboard
    window.restoreClipboard = () => Object.assign(navigator.clipboard, { write, writeText })
    navigator.clipboard.writeText = async (value) => {
      window.fragment = { value }
    }
    navigator.clipboard.write = async ([item]) => {
      window.fragment = {
        value: await (await item.getType('text/plain')).text(),
        html: await (await item.getType('text/html')).text(),
      }
    }
  })
  try {
    const copyReply = reply.getByRole('button', { name: '复制消息' })
    await copyReply.press('Enter')
    const markdown = await page.evaluate(() => window.fragment.value)
    assert.match(markdown, /^入口文件 \[src\/index\.js\]\(src\/index\.js\).*\*\*hello\*\*/)
    assert.doesNotMatch(markdown, /检查入口文件|已思考|已完成/)
    assert.equal(await copyReply.getAttribute('data-result'), 'success')
    const labels = message.locator('details[data-md-details] > summary')
    const disclosure = labels.first()
    assert.equal(await disclosure.innerText(), '思考过程')
    assert.equal(await labels.nth(1).innerText(), 'Thinking')
    assert.equal(await labels.nth(1).locator('strong').count(), 1)
    assert.equal(await labels.locator('code').innerText(), '▶ 思考示例')
    await page.locator('.transcript').evaluate((el) => (el.scrollTop = el.scrollHeight))
    const before = await disclosure.boundingBox()
    await disclosure.press('Space')
    await message.getByText('示例内容 0', { exact: true }).waitFor()
    assert.ok(Math.abs((await disclosure.boundingBox()).y - before.y) < 2)
    await disclosure.press('Enter')
    for (const article of [
      message,
      page.locator('article.user').filter({ hasText: '复制片段测试' }),
    ]) {
      assert.ok(
        await article.evaluate((row) => {
          const actions = row.querySelector('.messageActions')
          return (
            actions === row.lastElementChild &&
            actions.querySelectorAll('[aria-label="复制消息"]').length === 1 &&
            actions.getBoundingClientRect().top >=
              actions.previousElementSibling.getBoundingClientRect().bottom
          )
        }),
      )
    }
    await copy('复制表格').click()
    await page.waitForFunction(() => window.fragment?.html)
    const { value, html } = await page.evaluate(() => window.fragment)
    assert.equal(value, '文件\t内容\n入口\ta & b\n第二行\t值')
    assert.match(html, /<th>文件<\/th>/)
    assert.match(html, /<td>a &amp; b<\/td>/)
    assert.doesNotMatch(html, /button|src\/index|data-|复制/)
    await copy('复制代码块').press('Enter')
    assert.equal(await page.evaluate(() => window.fragment.value), js)
    assert.equal(await copy('复制代码块').getAttribute('data-result'), 'success')
    await copy('复制行内代码').first().click()
    assert.equal(await page.evaluate(() => window.fragment.value), 'git status --short')
    await message.locator('table').getByRole('button', { name: '复制行内代码' }).click()
    assert.equal(await page.evaluate(() => window.fragment.value), 'a & b')
    const tools = message.locator('details.turnActivity > summary')
    await tools.click()
    await message.locator('details.tool summary').click()
    await copy('复制工具输入').click()
    assert.equal(
      await page.evaluate(() => window.fragment.value),
      '{\n  "filePath": "src/index.js"\n}',
    )
    await copy('复制工具输出').click()
    assert.equal(
      await page.evaluate(() => window.fragment.value),
      'export const hello = "Hello, world!"\n',
    )
    await message.locator('details.tool summary').click()
    await tools.click()
    await copy('复制消息').click()
    assert.equal(await page.evaluate(() => window.fragment.value), '收到：' + sample)
    await page.evaluate(() => {
      navigator.clipboard.write = async () => {
        throw Error('rich text unsupported')
      }
    })
    await copy('复制表格').press('Space')
    assert.equal(await page.evaluate(() => window.fragment.value), value)
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => {
        throw Error('clipboard denied')
      }
    })
    await copy('复制代码块').click()
    assert.equal(await copy('复制代码块').getAttribute('data-result'), 'error')
    await copy('复制消息').press('Enter')
    assert.equal(await copy('复制消息').getAttribute('data-result'), 'error')
    assert.equal(await input.inputValue(), '复制后保留草稿')
    await message.locator('.copy-fragment[data-result]').first().waitFor({ state: 'detached' })
    console.log(
      '✓ Copied rich tables, TSV, fenced and inline code, and tool data without changing the draft',
    )
  } finally {
    await page.evaluate(() => {
      window.restoreClipboard()
      delete window.restoreClipboard
      delete window.fragment
    })
    await input.fill('')
  }
}
