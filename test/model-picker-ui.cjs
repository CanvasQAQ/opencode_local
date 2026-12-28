'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { setting } = require('./navigation.cjs')

const focused = (locator) => locator.evaluate((el) => el === document.activeElement)

function modelPicker({ page, button, output }, engine) {
  const model = button(engine + ' 模型')
  const strength = model.locator('.modelStrength')
  const panel = page.getByRole('dialog', { name: '模型选择', exact: true })
  const query = panel.getByRole('combobox', { name: '搜索模型', exact: true })
  const flyout = panel.locator('.modelFlyout')
  const card = panel.locator('.effortCard')
  const title = card.locator('.effortTitle')
  const slider = card.getByRole('slider', { name: '思考强度', exact: true })
  const selectModel = card.getByRole('button', { name: '选择模型', exact: true })
  async function checkLevel(name) {
    assert.equal(await slider.getAttribute('aria-valuetext'), name)
    assert.equal(await title.innerText(), name)
    assert.equal(await strength.innerText(), name)
    assert.equal(await flyout.isVisible(), false)
  }
  async function showList() {
    await selectModel.click()
    await query.and(page.locator(':focus')).waitFor()
    assert.ok(await slider.isVisible())
  }
  async function closeList() {
    await page.keyboard.press('Escape')
    await flyout.waitFor({ state: 'hidden' })
    assert.ok(await card.evaluate((el) => el.contains(document.activeElement)))
  }
  async function checkFlyout(narrow = false) {
    await flyout.getByRole('option', { selected: true }).waitFor()
    assert.equal(await button('返回思考强度').count(), 0)
    for (const menu of [card, flyout]) {
      assert.ok(
        await menu.evaluate((el) => {
          const { top, bottom, left, right } = el.getBoundingClientRect()
          return (
            top >= 0 &&
            left >= 0 &&
            right <= innerWidth &&
            bottom <= innerHeight &&
            el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
          )
        }),
        engine + ' picker covered or outside the viewport',
      )
    }
    const base = await card.boundingBox()
    const list = await flyout.boundingBox()
    if (!narrow) {
      assert.ok(list.x >= base.x + base.width, 'Model list should open to the right of the card')
      assert.ok(list.height > base.height, 'Model list should have its own height')
    } else {
      assert.ok(
        list.x >= base.x + base.width ||
          list.x + list.width <= base.x ||
          list.y >= base.y + base.height ||
          list.y + list.height <= base.y,
      )
    }
    return { base, list }
  }
  async function clickEdge(edge) {
    const { width, height } = await slider.boundingBox()
    await slider.click({ position: { x: edge === 'right' ? width - 4 : 4, y: height / 2 } })
  }
  async function captureCard(suffix = '') {
    await page.mouse.move(10, 10)
    const { x, y, width, height } = await card.boundingBox()
    const label = await title.boundingBox()
    const track = await slider.boundingBox()
    assert.ok(label.x >= track.x + track.width)
    assert.ok(Math.abs(label.y + label.height / 2 - track.y - track.height / 2) <= 3)
    assert.equal(await card.getByRole('button').count(), 1)
    assert.equal(
      (await card.innerText()).replace(await selectModel.innerText(), '').trim(),
      await title.innerText(),
    )
    await page.screenshot({
      path: path.join(output, engine.toLowerCase() + '-effort-card' + suffix + '.png'),
      clip: { x: x - 1, y: y - 6, width: width + 2, height: height + 12 },
      scale: 'device',
      animations: 'disabled',
    })
  }
  async function captureFlyout(suffix = '') {
    await page.mouse.move(10, 10)
    const { base, list } = await checkFlyout()
    const y = Math.min(base.y, list.y)
    const bottom = Math.max(base.y + base.height, list.y + list.height)
    await page.screenshot({
      path: path.join(output, engine.toLowerCase() + '-model-flyout' + suffix + '.png'),
      clip: {
        x: base.x - 4,
        y: y - 6,
        width: list.x + list.width - base.x + 10,
        height: bottom - y + 12,
      },
      scale: 'device',
      animations: 'disabled',
    })
  }
  return {
    model,
    strength,
    panel,
    card,
    query,
    slider,
    selectModel,
    checkLevel,
    showList,
    closeList,
    checkFlyout,
    clickEdge,
    captureCard,
    captureFlyout,
  }
}

async function narrowPickers(fixture, engine, custom = false) {
  const { app, page, button, output } = fixture
  const { model, strength, panel, card, slider, selectModel, showList, closeList, checkFlyout } =
    modelPicker(fixture, engine)
  const original = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const size = win.getSize()
    win.setSize(880, 600)
    return size
  })
  await button('终端').click()
  await button('新建终端').waitFor()
  const shot = (name) =>
    page.screenshot({
      path: path.join(output, engine.toLowerCase() + '-' + name + '.png'),
      scale: 'css',
    })
  assert.ok(await page.locator('.toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(
    await page.locator('.toolbar').evaluate((el) => {
      const choices = el.querySelector('.toolbarChoices').getBoundingClientRect()
      const actions = el.querySelector('.toolbarActions').getBoundingClientRect()
      return actions.top < choices.bottom && actions.bottom > choices.top
    }),
    'The send button should fit next to the model controls in a split view',
  )
  assert.equal(await page.getByRole('button', { name: /^(推理|思考)强度$/ }).count(), 0)
  if (custom) {
    assert.equal(await strength.count(), 0)
    await shot('narrow')
  }
  await model.click()
  if (!custom) {
    await slider.waitFor()
    const menu = await card.boundingBox()
    const track = await slider.boundingBox()
    assert.ok(track.width > track.height)
    assert.equal(await panel.getByRole('button').count(), 1)
    for (const item of [slider, selectModel]) {
      const box = await item.boundingBox()
      assert.ok(box.x >= menu.x && box.x + box.width <= menu.x + menu.width)
      assert.ok(box.y >= menu.y && box.y + box.height <= menu.y + menu.height)
    }
    await shot('effort-narrow')
    const composer = await page.locator('.composer').boundingBox()
    await page.screenshot({
      path: path.join(output, engine.toLowerCase() + '-model-menu.png'),
      scale: 'css',
      clip: {
        x: composer.x - 12,
        y: menu.y - 12,
        width: composer.width + 24,
        height: composer.y + composer.height - menu.y + 24,
      },
    })
    await showList()
  }
  await checkFlyout(true)
  assert.equal(await slider.isVisible(), !custom)
  await shot(custom ? 'custom-model-narrow' : 'models-narrow')
  if (!custom) await closeList()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await button('关闭面板').click()
  if (engine === 'OpenCode') {
    const grip = page.getByRole('separator', { name: '调整左侧栏宽度' })
    await grip.press('End')
    await grip.and(page.locator('[aria-valuenow="520"]')).waitFor()
    await model.click()
    await selectModel.press('ArrowRight')
    const { base, list } = await checkFlyout(true)
    assert.ok(list.x + list.width <= base.x && base.x - list.x - list.width < 16)
    await shot('models-left')
    await page.keyboard.press('ArrowLeft')
    await slider.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('Escape')
    await grip.press('Enter')
  }
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
    original,
  )
}

module.exports = async function checkModelPicker(fixture) {
  const { page, button, option, input, visible, output } = fixture
  const {
    model,
    strength,
    panel,
    query,
    slider,
    selectModel,
    checkLevel,
    showList,
    closeList,
    checkFlyout,
    clickEdge,
    captureCard,
    captureFlyout,
  } = modelPicker(fixture, 'OpenCode')
  const shot = (name) => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' })
  const draft = '保留模型选择前的草稿'
  await input.fill(draft)
  await input.evaluate((el) => el.setSelectionRange(2, 4))
  await model.click()
  await slider.and(page.locator(':focus')).waitFor()
  assert.equal(await selectModel.innerText(), '示例模型')
  await checkLevel('默认')
  assert.equal(await slider.inputValue(), '0')
  assert.equal(await slider.getAttribute('max'), '4')
  await captureCard('-default')
  await shot('model-picker')
  await slider.press('ArrowRight')
  await checkLevel('低')
  await clickEdge('left')
  await checkLevel('默认')
  await showList()
  assert.equal(await option('示例模型').getAttribute('aria-selected'), 'true')
  await captureFlyout()
  await shot('opencode-models')
  await closeList()
  await checkLevel('默认')
  await slider.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await focused(model))

  await model.press('ArrowDown')
  await checkFlyout()
  assert.ok(await slider.isVisible())
  await query.fill('示例服务')
  assert.equal(await panel.getByRole('option').count(), 2)
  await model.click()
  await panel.waitFor({ state: 'hidden' })
  await model.press('ArrowUp')
  await query.and(page.locator(':focus')).waitFor()
  assert.equal(await query.inputValue(), '')
  await query.fill('local preview')
  await query.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(await model.getAttribute('value'), 'demo/code')
  await query.press('Enter')
  assert.equal(await model.getAttribute('value'), 'local/preview')
  await slider.and(page.locator(':focus')).waitFor()
  assert.equal(await selectModel.innerText(), 'Preview')
  assert.equal(await slider.getAttribute('max'), '2')
  await checkLevel('默认')
  await slider.press('ArrowRight')
  await checkLevel('最低')
  await slider.press('End')
  await checkLevel('高')
  await slider.press('Enter')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await focused(input))
  assert.deepEqual(await input.evaluate((el) => [el.selectionStart, el.selectionEnd]), [2, 4])
  await model.press('Enter')
  await checkLevel('高')
  await showList()
  assert.equal(await query.inputValue(), '')
  await option('Preview').click()
  await checkLevel('高')
  await showList()
  await option('Extra').click()
  await checkLevel('默认')
  await slider.press('End')
  await checkLevel('custom')
  await showList()
  await option('Fast').click()
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await model.getAttribute('value'), 'local/fast')
  assert.equal(await strength.count(), 0)
  assert.ok(await focused(input))
  await model.click()
  await query.and(page.locator(':focus')).waitFor()
  assert.equal(await selectModel.innerText(), 'Fast')
  assert.equal(await slider.count(), 0)
  await captureFlyout('-fast')
  await shot('opencode-models-fast')
  await query.press('Shift+Tab')
  assert.ok(await focused(selectModel))
  await page.keyboard.press('Shift+Tab')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await focused(model))
  await model.click()
  await query.fill('not-a-model')
  await visible('未找到模型')
  assert.equal(await slider.count(), 0)
  await query.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await model.getAttribute('value'), 'local/fast')
  await model.press('Enter')
  await query.fill('demo')
  const first = await query.getAttribute('aria-activedescendant')
  assert.ok(first)
  await query.press('ArrowDown')
  assert.notEqual(await query.getAttribute('aria-activedescendant'), first)
  await query.press('ArrowUp')
  assert.equal(await query.getAttribute('aria-activedescendant'), first)
  await query.fill('demo/code')
  await query.press('Enter')
  assert.equal(await model.getAttribute('value'), 'demo/code')
  await checkLevel('默认')
  await slider.click()
  await checkLevel('中')
  await captureCard('-blue')
  const track = await slider.boundingBox()
  const y = track.y + track.height / 2
  await page.mouse.move(track.x + track.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(track.x + track.width - 4, y, { steps: 6 })
  await page.mouse.up()
  await checkLevel('极高')
  await clickEdge('left')
  await checkLevel('默认')
  await slider.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await model.click()
  await slider.waitFor()
  await clickEdge('right')
  await checkLevel('极高')
  await captureCard()
  await shot('model-effort')
  await slider.press('Home')
  await checkLevel('默认')
  await slider.press('ArrowRight')
  await checkLevel('低')
  await slider.press('End')
  await checkLevel('极高')
  await slider.press('ArrowLeft')
  await checkLevel('高')
  await slider.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await focused(model))
  assert.equal(await strength.innerText(), '高')
  assert.equal(await input.inputValue(), draft)

  await narrowPickers(fixture, 'OpenCode')
  await setting(button, '深色')
  await page.waitForSelector('html[data-theme="dark"]')
  await model.click()
  await checkLevel('高')
  await captureCard('-dark')
  await shot('model-picker-dark')
  await showList()
  await shot('opencode-models-dark')
  await closeList()
  await slider.press('Home')
  await checkLevel('默认')
  await slider.press('Enter')
  await setting(button, '浅色')
  await page.waitForSelector('html[data-theme="light"]')
  assert.equal(await input.inputValue(), draft)
  await input.fill('')
  console.log('✓ Compact effort card, model navigation, keyboard, custom variants and split view')
}

module.exports.modelPicker = modelPicker
module.exports.narrowPickers = narrowPickers
