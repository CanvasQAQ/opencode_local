const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { checkTitleBar } = require('./navigation.cjs')

module.exports = async function checkChatFiles({ page, app, data, input, button, output, send }) {
  const imageFile = path.join(data, 'saved.png')
  const original = fs.readFileSync(path.join(__dirname, '../assets/icon.png'))
  await app.evaluate(({ dialog }, filePath) => {
    global.savedChatDialog = dialog.showSaveDialog
    dialog.showSaveDialog = async (_, options) => ({
      canceled: !options.defaultPath.endsWith('报告 01.png'),
      filePath,
    })
  }, imageFile)
  await page.evaluate(() => {
    const { write, writeText } = navigator.clipboard
    window.resetFileClipboard = () => Object.assign(navigator.clipboard, { write, writeText })
    navigator.clipboard.writeText = async (value) => {
      window.chatCopy = value
    }
    navigator.clipboard.write = async ([item]) => {
      window.copiedPicture = (await item.getType('image/png')).size
    }
  })
  const chat = page.locator('article.assistant')
  const link = (name) => chat.getByRole('button', { name, exact: true })
  const image = async (name) => {
    const img = chat.getByRole('img', { name, exact: true })
    await img.scrollIntoViewIfNeeded()
    assert.equal(
      await img.evaluate(async (el) => {
        await el.decode()
        return el.naturalWidth
      }),
      1024,
    )
  }
  const dialog = page.getByRole('dialog', { name: '图片预览' })
  const menu = page.getByRole('dialog', { name: '消息文件操作' })
  const idle = () => button('停止生成').waitFor({ state: 'hidden' })
  try {
    await send('生成一张测试图')
    await link('查看原图').waitFor()
    await idle()
    await image('报告 01.png')
    await input.fill('图片预览时要保留的草稿')
    await page.screenshot({ path: path.join(output, 'chat-preview.png'), scale: 'css' })
    await link('查看原图').click({ button: 'right' })
    await menu.getByRole('button', { name: '复制原始路径' }).click()
    assert.equal(
      await page.evaluate(() => window.chatCopy),
      'file:///tmp/%E6%8A%A5%E5%91%8A%2001.png',
    )
    await link('src/index.js:1').press('Shift+F10')
    await menu.getByRole('button', { name: '复制绝对路径' }).click()
    assert.equal(await page.evaluate(() => window.chatCopy), '/work/demo/src/index.js')
    await link('src/index.js:1').click({ button: 'right' })
    await menu.getByRole('button', { name: '下载文件…' }).click()
    await page.locator('.feedback[data-kind=downloading]').waitFor({ state: 'hidden' })
    assert.equal(
      await page.locator('.feedback:is([data-kind=saved], [data-kind=failed])').count(),
      0,
    )
    await link('查看图片 报告 01.png').click({ button: 'right' })
    await menu.getByRole('button', { name: '下载图片…' }).click()
    await page.getByText('已下载 saved.png').waitFor()
    assert.deepEqual(fs.readFileSync(imageFile), original)
    fs.renameSync(imageFile, path.join(data, 'saved-from-menu.png'))
    await button('显示位置').click()
    await page.getByText('找不到文件，可能已移动或删除').waitFor()
    await button('关闭提醒').click()
    await link('src/index.js:1').click()
    await page.locator('.ins-marker').waitFor({ state: 'attached' })
    await button('关闭面板').click()
    await link('查看图片 报告 01.png').click()
    await dialog.waitFor()
    await checkTitleBar(dialog.locator('.viewer-bar'))
    await button('放大').click()
    await button('适应窗口').click()
    await button('原始大小').click()
    await button('缩小').click()
    await button('适应窗口').click()
    await page.screenshot({ path: path.join(output, 'image-viewer.png'), scale: 'css' })
    await button('复制原始路径').click()
    assert.equal(await page.evaluate(() => window.chatCopy), '/tmp/报告 01.png')
    await button('复制图片').click()
    await page.waitForFunction(() => window.copiedPicture > 0)
    await button('下载图片').click()
    await dialog.getByText('已下载 saved.png').waitFor()
    assert.deepEqual(fs.readFileSync(imageFile), original)
    await dialog.getByRole('button', { name: '显示位置' }).click()
    await dialog.locator('.feedback').waitFor({ state: 'hidden' })
    assert.equal(await app.evaluate(({ app }) => app.revealedFile), imageFile)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await input.inputValue(), '图片预览时要保留的草稿')
    await send('项目内图\n\n![结果](output/chart.png)')
    await image('chart.png')
    await idle()
    await link('查看图片 chart.png').click({ button: 'right' })
    await menu.getByRole('button', { name: '复制原始路径' }).click()
    assert.equal(await page.evaluate(() => window.chatCopy), 'output/chart.png')
    await send('展示附件')
    await image('附件.png')
    await image('工具图.png')
    await idle()
    // Sending while reading an earlier image should reveal the new reply,
    // including lazy thumbnails that load only when they approach the viewport.
    const transcript = page.locator('.transcript')
    await transcript.evaluate((el) => {
      el.scrollTop -= 480
    })
    await page.waitForFunction(() => {
      const el = document.querySelector('.transcript')
      return el.scrollHeight - el.scrollTop - el.clientHeight > 400
    })
    await send('找不到 /tmp/missing.png。\n\n```sh\ncat /tmp/do-not-read.png\n```')
    await link('重试加载 missing.png').waitFor()
    await idle()
    assert.ok(
      await transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2),
    )
    assert.equal(await chat.locator('pre button.file-link').count(), 0)
    await link('/tmp/missing.png').click({ button: 'right' })
    await menu.getByRole('button', { name: '复制原始路径' }).click()
    assert.equal(await page.evaluate(() => window.chatCopy), '/tmp/missing.png')
    await link('重试加载 missing.png').click()
    await image('missing.png')
    await link('src/index.js:1').click({ button: 'right' })
    await menu.getByRole('button', { name: '引用到当前对话' }).click()
    await page.getByTitle('src/index.js · 移除').click()
    assert.equal(await input.inputValue(), '')
    console.log(
      '✓ Linked source paths, previewed project, /tmp and attachment images, zoomed, copied and saved originals',
    )
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = global.savedChatDialog
      delete global.savedChatDialog
    })
    await page.evaluate(() => {
      window.resetFileClipboard()
      delete window.resetFileClipboard
    })
  }
}
