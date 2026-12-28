'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const { modelPicker } = require('./model-picker-ui.cjs')

module.exports = async function checkLongCatalog(fixture) {
  const { app, page, option, output } = fixture
  const { model, panel, query, slider, selectModel, showList, checkFlyout, checkLevel } =
    modelPicker(fixture, 'OpenCode')
  const models = {}
  for (const family of ['Aurora', 'Atlas', 'Nova', 'Orion', 'Horizon']) {
    for (const variant of ['Mini', 'Pro', 'Coder', 'Vision', 'Reasoning', 'Max']) {
      const id = (family + '-' + variant).toLowerCase()
      models[id] = { id, name: family + ' ' + variant }
    }
  }
  const name = 'Horizon-Coder-70B-Instruct-Extended-Context-Research-Preview-2026-12'
  models.preview = { id: 'preview', name, variants: { low: {}, high: {} } }
  await app.evaluate(({ app }, models) => {
    app.fixtures.get('test.example').fixture.addProvider('/work/demo', {
      id: 'studio',
      name: 'Studio',
      models,
    })
  }, models)

  await model.click()
  await slider.press('End')
  await slider.press('ArrowLeft')
  await checkLevel('高')
  await showList()
  const last = option(name)
  await last.waitFor({ state: 'attached' })
  await checkFlyout()
  const list = panel.getByRole('listbox', { name: '模型', exact: true })
  const searchBox = await query.boundingBox()
  const listBox = await list.boundingBox()
  const height = await list.evaluate((el) => el.scrollHeight)
  assert.ok(height > listBox.height * 2)
  await query.fill('Horizon-Coder-70B')
  assert.deepEqual(await query.boundingBox(), searchBox)
  assert.equal(await list.getByRole('option').count(), 1)
  await query.clear()
  assert.ok((await last.boundingBox()).y >= listBox.y + listBox.height)
  await list.hover()
  await page.mouse.wheel(0, height)
  await page.waitForFunction(
    (el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
    await list.elementHandle(),
  )
  await page.mouse.move(10, 10)
  assert.deepEqual(await query.boundingBox(), searchBox)
  assert.deepEqual(await list.boundingBox(), listBox)
  assert.ok(await list.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const row = await last.boundingBox()
  assert.ok(row.y >= listBox.y && row.y + row.height <= listBox.y + listBox.height)
  assert.ok(row.x >= listBox.x && row.x + row.width <= listBox.x + listBox.width)
  await page.screenshot({ path: path.join(output, 'opencode-models-long.png'), scale: 'css' })
  await last.click()
  await checkLevel('默认')
  assert.equal(await model.getAttribute('value'), 'studio/preview')
  assert.equal(await selectModel.innerText(), name)
  for (const control of [model, selectModel]) {
    assert.ok(await control.evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await slider.press('Enter')
  await panel.waitFor({ state: 'hidden' })
  console.log(
    '✓ Independently scrolled the model list, kept search fixed and selected its long final row',
  )
}
