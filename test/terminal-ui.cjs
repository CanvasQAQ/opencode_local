'use strict'
const assert = require('node:assert/strict')

module.exports = async function checkTerminal({ page, button, option }) {
  await button('终端').click()
  const connection = page.waitForEvent('websocket')
  await button('新建终端').click()
  const ws = await connection
  assert.ok(ws.url().includes('/api/pty/'))
  assert.equal(new URL(ws.url()).searchParams.get('ticket'), 'test-ticket')
  await page.waitForFunction(() =>
    document.querySelector('.xterm-rows')?.textContent.includes('Fixture terminal'),
  )
  await button('切换终端').click()
  await option('选择终端').waitFor()
  await page.keyboard.press('Escape')
  await button('结束终端').click()
  await button('结束').click()
  await button('关闭面板').click()
  console.log('✓ Opened and closed the fixture terminal through the authenticated WebSocket')
}
