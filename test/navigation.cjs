'use strict'
const assert = require('node:assert/strict')

async function checkTitleBar(titleBar) {
  const issues = await titleBar.evaluate((bar) => {
    const region = (el) => getComputedStyle(el).getPropertyValue('app-region')
    const area = navigator.windowControlsOverlay.getTitlebarAreaRect()
    const issues = []
    if (region(bar) !== 'drag') issues.push('missing drag region')
    const bounds = bar.getBoundingClientRect()
    if (bar.scrollWidth > bar.clientWidth || bounds.top !== 0) issues.push('misplaced title bar')
    if (bar.matches('.titleBar')) {
      if (!bar.matches('#root > header') || !bar.querySelector('.titleBrand img'))
        issues.push('missing standalone brand')
      const brand = bar.querySelector('.titleBrand').getBoundingClientRect()
      if (navigator.platform.startsWith('Mac')) {
        if (Math.abs(brand.left + brand.right - innerWidth) > 2) issues.push('off-centre brand')
      } else if (brand.left > area.left + 20) issues.push('misplaced brand')
      const workspace = document.querySelector('#root > .workspace')
      if (workspace && workspace.getBoundingClientRect().top !== bounds.bottom)
        issues.push('workspace must start below the title bar')
      if (workspace && bar.querySelector('button')) issues.push('workspace controls in title bar')
      for (const el of bar.parentElement.querySelectorAll('.chat > .top, .sessionTitle, .crumb'))
        if (region(el) === 'drag') issues.push('drag: ' + el.className)
    }
    for (const el of bar.querySelectorAll('.titleBrand, :scope > span, button')) {
      const rect = el.getBoundingClientRect()
      if (!rect.width) continue
      const name = el.ariaLabel || el.className
      if (el.matches('button') && region(el) !== 'no-drag') issues.push('drag: ' + name)
      if (rect.left < area.left || rect.right > area.right)
        issues.push('window controls overlap: ' + name)
    }
    return issues
  })
  assert.deepEqual(issues, [])
}

async function setting(button, name) {
  if (await button('个人菜单').isVisible()) {
    await button('个人菜单').click()
    if (name === '插件管理') return button(name).click()
  }
  await button('设置').click()
  await button(name).click()
  if (['跟随系统', '浅色', '深色'].includes(name)) await button('关闭设置').click()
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

module.exports = { setting, disconnect, waitForDesktop, checkTitleBar }
