const assert = require('node:assert/strict')

module.exports = async function checkMessageCopy({ page, button, input, send }) {
  const js = 'const text = "<tag> & 中文"\nif (text) {\n  console.log(text)\n}'
  const sample = [
    '复制片段测试 `git status --short`',
    '',
    '| 文件 | 内容 |',
    '| --- | --- |',
    '| [入口](src/index.js#L1) | `a & b` |',
    '| 第二行 | **值** |',
    '',
    '```js',
    js,
    '```',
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
    await copy('复制行内代码').last().click()
    assert.equal(await page.evaluate(() => window.fragment.value), 'a & b')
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
