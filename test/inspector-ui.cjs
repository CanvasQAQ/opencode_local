const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { setting } = require('./navigation.cjs')

module.exports = async function checkInspector({ page, app, data, input, button, output }) {
  const dest = path.join(data, 'local-index.js')
  const capture = async (name) => {
    const center = await page.evaluate(() => Math.round(innerWidth / 2))
    await page.screenshot({
      path: path.join(output, name + '.png'),
      scale: 'css',
      clip: { x: center - 240, y: 28, width: 480, height: 125 },
    })
  }
  await app.evaluate(({ app, dialog }, filePath) => {
    app.downloadGate = new Promise((resolve) => (app.finishDownload = resolve))
    dialog.showSaveDialog = async (_, options) => ({
      canceled: !options.defaultPath.endsWith('index.js'),
      filePath,
    })
  }, dest)
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copiedPath = text
    }
  })
  await input.fill('未发送的文件草稿')
  await button('文件').click()
  const panel = page.getByLabel('项目检查器')
  const handle = page.getByRole('separator', { name: '调整右侧栏宽度' })
  const initial = (await panel.boundingBox()).width
  const box = await handle.boundingBox()
  await page.mouse.move(box.x + 4, box.y + 240)
  await page.mouse.down()
  await page.mouse.move(box.x - 86, box.y + 240, { steps: 8 })
  await page.mouse.up()
  await page.waitForFunction(
    async (width) =>
      document.querySelector('.inspector').offsetWidth === width &&
      (await window.desktop.read()).profiles[0].workspace.inspectorWidth === width,
    initial + 90,
  )
  assert.equal((await panel.boundingBox()).width, initial + 90)
  await button('关闭面板').click()
  await button('文件').click()
  assert.equal((await panel.boundingBox()).width, initial + 90)
  await handle.press('ArrowRight')
  assert.equal((await panel.boundingBox()).width, initial + 74)
  await handle.press('End')
  assert.ok((await page.locator('.chat').boundingBox()).width >= 340)
  await handle.press('Home')
  assert.equal((await panel.boundingBox()).width, 270)
  await handle.press('Enter')
  assert.equal((await panel.boundingBox()).width, initial)
  await button('src').click({ button: 'right' })
  assert.equal(await button('下载文件…').count(), 0)
  await button('复制绝对路径').click()
  assert.equal(await page.evaluate(() => window.copiedPath), '/work/demo/src')
  await button('src').click()
  await button('index.js').click({ button: 'right' })
  await page.screenshot({ path: path.join(output, 'file-menu.png'), scale: 'css' })
  await button('复制相对路径').click()
  assert.equal(await page.evaluate(() => window.copiedPath), 'src/index.js')
  await button('index.js').press('Shift+F10')
  await button('下载文件…').click()
  const progress = page.getByRole('progressbar', { name: '下载进度' })
  await page.locator('.feedback').getByText('32%').waitFor()
  assert.equal(await progress.getAttribute('value'), '12')
  assert.equal(await progress.getAttribute('max'), '37')
  assert.ok((await progress.boundingBox()).height >= 5)
  await page.getByText('12 B / 37 B').waitFor()
  await button('关闭面板').click()
  await capture('download-progress')
  assert.equal(fs.existsSync(dest), false)
  await app.evaluate(({ app }) => app.finishDownload())
  await page.getByText('已下载 local-index.js').waitFor()
  await progress.waitFor({ state: 'hidden' })
  await capture('download-feedback')
  assert.equal(fs.readFileSync(dest, 'utf8'), 'export const hello = "Hello, world!"\n')
  // A renderer-supplied path is never a valid reveal token.
  assert.ok((await page.evaluate((file) => window.desktop.revealDownload(file), dest)).error)
  assert.equal(await app.evaluate(({ app }) => app.revealedFile), undefined)
  await button('显示位置').click()
  await page.locator('.feedback').waitFor({ state: 'hidden' })
  assert.equal(await app.evaluate(({ app }) => app.revealedFile), dest)
  await button('文件').click()
  await page.getByLabel('搜索项目').fill('index')
  await button('src/index.js').click({ button: 'right' })
  await button('复制绝对路径').click()
  assert.equal(await page.evaluate(() => window.copiedPath), '/work/demo/src/index.js')
  await button('src/index.js').click()
  await button('文件操作').click()
  await app.evaluate(({ app }) => {
    app.chunkedDownload = true
    app.downloadGate = new Promise((resolve) => (app.finishDownload = resolve))
  })
  await button('下载文件…').click()
  await page.getByText('已接收 12 B').waitFor()
  assert.equal(await progress.count(), 0)
  await setting(button, '深色')
  await page.waitForSelector('html[data-theme="dark"]')
  await capture('download-unknown-dark')
  await app.evaluate(({ app }) => {
    app.chunkedDownload = false
    app.finishDownload()
  })
  await page.getByText('已下载 local-index.js').waitFor()
  await capture('download-feedback-dark')
  await button('关闭提醒').click()
  await page.locator('.feedback').waitFor({ state: 'hidden' })
  await setting(button, '跟随系统')
  await setting(button, '浅色')
  await page.waitForSelector('html[data-theme="light"]')
  await handle.press('ArrowLeft')
  await handle.dblclick()
  await page.waitForFunction(
    (width) => document.querySelector('.inspector').offsetWidth === width,
    initial,
  )
  await button('关闭面板').click()
  assert.equal(await input.inputValue(), '未发送的文件草稿')
  await input.fill('')
  console.log(
    '✓ Resized and restored inspector, copied remote paths, saved a file and preserved the draft',
  )
}
