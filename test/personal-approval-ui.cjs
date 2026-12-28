'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright')
const { createPlugins } = require('../desktop/plugins.cjs')
const { createStore } = require('../desktop/store.cjs')
const { version } = require('../modules/personal-approval/manifest.json')

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-approval-'))
  let app
  try {
    const directory = '/work/demo'
    const store = createStore(dir)
    const { profile } = store.prepare({ host: 'test.example', auto: true, port: 4096 })
    store.remember(profile)
    store.workspace(profile.id, {
      projects: [directory, '/work/other'],
      directory,
      sessionID: 'ses_demo',
    })
    store.opened(profile.id, true)
    const file = path.join(
      __dirname,
      '../dist/plugins/personal-approval-' + version + '.chamber-plugin',
    )
    const [plugin] = await createPlugins(dir).manage(
      { action: 'install', bytes: fs.readFileSync(file) },
      { showMessageBox: async () => ({ response: 1 }) },
    )
    assert.equal(plugin.id, 'permission-review')
    assert.equal(plugin.enabled, true)

    const env = { ...process.env, CHAMBER_TEST_DATA: dir }
    delete env.ELECTRON_RUN_AS_NODE
    app = await _electron.launch({ args: [path.join(__dirname, 'fake-main.cjs')], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(9000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const button = (name) => page.getByRole('button', { name, exact: true })
    const input = page.getByLabel('消息', { exact: true })
    const idle = () => button('停止生成').waitFor({ state: 'hidden' })
    const send = async (text) => {
      await input.fill(text)
      await button('发送').click()
    }
    // These strings only become fixture permission events. No shell is invoked.
    const ask = (command) =>
      app.evaluate(
        ({ app }, command) =>
          app.fixtures.get('test.example').fixture.askCommand('/work/demo', 'ses_demo', command),
        command,
      )
    const approve = async (trigger) => {
      const [response, id] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().includes('/permission/'),
        ),
        trigger(),
      ])
      assert.ok(response.ok())
      if (id) assert.equal(new URL(response.url()).pathname, '/api/permission/' + id + '/reply')
      assert.deepEqual(response.request().postDataJSON(), { reply: 'once' })
      await idle()
    }
    await app.evaluate(({ app }) => app.releaseHistory())
    await page.getByText('已有回复', { exact: true }).waitFor()
    for (const text of ['请求审批', '请求外部目录', '组合请求']) await approve(() => send(text))
    await send('请提问')
    await page.getByRole('radio', { name: '中文' }).check()
    await button('提交回答').click()
    await page.getByText('收到：中文', { exact: true }).waitFor()
    await idle()

    // Keep both deletions pending through navigation and a later, permitted pipeline.
    const deletions = ['rm -f stale.txt', 'cd build && rm -rf cache | cat']
    const ids = []
    for (const command of deletions) ids.push(await ask(command))
    await button('other').click({ modifiers: ['ControlOrMeta'] })
    await page.getByText('暂无会话', { exact: true }).waitFor()
    await approve(() => ask('cd src && npm test | tee results.log; git status'))
    assert.equal(await button('other').getAttribute('aria-current'), 'location')
    await approve(() => send('请求外部目录'))
    await button('示例会话').click()
    for (const command of deletions) {
      await page.getByRole('region', { name: '权限请求内容' }).getByText(command).waitFor()
      await button('拒绝').click()
    }
    await button('拒绝').waitFor({ state: 'hidden' })
    const replies = await app.evaluate(({ app }) =>
      app.requests.filter((r) => r.method === 'POST' && /^\/(permission|question)\//.test(r.path)),
    )
    assert.deepEqual(
      replies.map((r) => r.body.reply ?? r.body.answers),
      ['once', 'once', 'once', [['中文']], 'once', 'once', 'reject', 'reject'],
    )
    assert.equal(replies[4].directory, directory)
    assert.equal(replies[5].directory, '/work/other')
    assert.deepEqual(
      replies.slice(-2).map((r) => r.path),
      ids.map((id) => '/permission/' + id + '/reply'),
    )
    const shield = button('直接批准设置')
    const toggle = page.getByLabel('本项目自动批准', { exact: true })
    await shield.click()
    await page
      .getByRole('dialog', { name: '批准记录' })
      .getByText('cd src && npm test | tee results.log; git status')
      .waitFor()
    await toggle.uncheck()
    await button('关闭窗口').click()
    assert.equal(await shield.getAttribute('data-enabled'), 'false')
    const pending = await ask('pwd')
    await button('允许一次').waitFor()
    await shield.click()
    await approve(async () => {
      await toggle.check()
      return pending
    })
    await button('关闭窗口').click()
    assert.equal(await shield.getAttribute('data-enabled'), 'true')
    assert.deepEqual(errors, [])
    console.log(
      '✓ Approved access and pipelines across projects, left deletions and questions for the user',
    )
  } finally {
    await app?.close()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
