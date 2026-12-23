'use strict'

async function setting(button, name) {
  await button('设置').click()
  const option = button(name)
  await option.click()
  if (['跟随系统', '浅色', '深色'].includes(name)) await button('关闭设置').click()
  if (name === '插件管理') await option.waitFor({ state: 'hidden' })
}

async function disconnect(button) {
  await button('管理服务').click()
  await button('断开连接').click()
}

// Evaluate and await the value on each pass. A Promise itself is truthy
// even when an IPC check eventually resolves to false.
async function waitForDesktop(page, predicate, arg) {
  const end = Date.now() + 9000
  do {
    if (await page.evaluate(predicate, arg)) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  } while (Date.now() < end)
  throw Error('Timed out waiting for desktop state: ' + predicate)
}

module.exports = { setting, disconnect, waitForDesktop }
