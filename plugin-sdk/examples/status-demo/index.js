/** @typedef {Pick<import('../../api').StatusOptions, 'icon' | 'tooltip' | 'onClick'>} Display */

/** @param {import('../../api').PluginAPI} api */
async function activate(api) {
  let percent = 35
  let style = 0
  let samples = [8, 13, 6, 15, 11, 20, 14, 18]
  let bars = false
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer

  // Rebuild the icon and both previews from the same snapshot.
  /** @returns {Display} */
  function progressDisplay() {
    const level = { value: percent, max: 100 }
    /** @type {import('../../api').StatusIcon[]} */
    const icons = [
      { type: 'ring', ...level, color: 'accent' },
      { type: 'bar', ...level },
      { type: 'segments', ...level },
      { type: 'text', text: String(percent) },
      { type: 'spinner' },
      { type: 'icon', name: 'star', badge: '1' },
      {
        type: 'vector',
        shapes: [
          { type: 'circle', cx: 12, cy: 12, r: 10 },
          {
            type: 'polyline',
            points: [
              [7, 12],
              [11, 16],
              [17, 8],
            ],
            color: 'success',
          },
        ],
      },
    ]
    const title = '模拟进度'
    /** @type {import('../../api').StatusDisplayBlock[]} */
    const content = [
      { type: 'row', label: '完成度', value: percent + '%' },
      { type: 'progress', ...level },
    ]
    return {
      icon: icons[style % icons.length],
      tooltip: { title, content },
      onClick: {
        type: 'popover',
        title,
        content: [
          ...content,
          { type: 'divider' },
          { type: 'button', title: timer ? '暂停演示' : '自动演示', command: 'toggle' },
          { type: 'button', title: '推进一步', command: 'advance' },
          { type: 'button', title: '切换图标', command: 'style' },
        ],
      },
    }
  }

  /** @returns {Display} */
  function trendDisplay() {
    const title = '模拟趋势'
    const latest = String(samples.at(-1))
    return {
      icon: { type: bars ? 'bars' : 'sparkline', values: samples },
      tooltip: { title, text: '最新样本 ' + latest },
      onClick: {
        type: 'popover',
        title,
        content: [
          { type: 'row', label: '最新样本', value: latest },
          { type: 'chart', values: samples },
          { type: 'button', title: '更新样本', command: 'sample' },
          { type: 'button', title: '查看详情', command: 'details' },
        ],
      },
    }
  }

  const progress = api.status.create({
    id: 'progress',
    location: 'sidebar.footer',
    title: '进度示例',
    ...progressDisplay(),
  })
  const trend = api.status.create({
    id: 'trend',
    location: 'sidebar.footer',
    title: '趋势示例',
    ...trendDisplay(),
  })
  await Promise.all([progress.ready, trend.ready])

  api.commands.register('toggle', async () => {
    if (timer) {
      clearInterval(timer)
      timer = undefined
    } else {
      // The Worker and its timers are terminated together on reload or disable.
      timer = setInterval(async () => {
        percent = (percent + 1) % 101
        samples = [...samples.slice(1), Math.round(5 + Math.random() * 20)]
        await Promise.all([progress.update(progressDisplay()), trend.update(trendDisplay())])
      }, 1000)
    }
    await progress.update(progressDisplay())
  })
  api.commands.register('advance', async () => {
    percent = percent === 100 ? 0 : Math.min(100, percent + 10)
    await progress.update(progressDisplay())
  })
  api.commands.register('style', async () => {
    style++
    await progress.update(progressDisplay())
  })
  api.commands.register('sample', async () => {
    samples = [...samples.slice(1), samples[0]]
    bars = !bars
    await trend.update(trendDisplay())
  })
  api.commands.register('details', async () => {
    await api.ui.show({ view: 'dialog', title: '样本详情', text: samples.join(' · ') })
  })

  /** @type {import('../../api').StatusItem | undefined} */
  let shortcut
  api.commands.register('shortcut', async () => {
    if (shortcut) {
      await shortcut.dispose()
      shortcut = undefined
      return
    }
    shortcut = api.status.create({
      id: 'shortcut',
      location: 'sidebar.footer',
      title: '快捷示例',
      icon: { type: 'icon', name: 'chart' },
      tooltip: '查看样本详情',
      onClick: { type: 'command', command: 'details' },
    })
    await shortcut.ready
  })
}
