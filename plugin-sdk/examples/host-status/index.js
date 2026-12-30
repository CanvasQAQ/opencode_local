/** @param {string} text */
function memoryUsage(text) {
  const total = Number(/^MemTotal:[ \t]+(\d+)[ \t]+kB$/m.exec(text)?.[1])
  const available = Number(/^MemAvailable:[ \t]+(\d+)[ \t]+kB$/m.exec(text)?.[1])
  if (
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    !Number.isSafeInteger(available) ||
    available > total
  )
    throw Error('内存信息不完整')
  const used = total - available
  const percent = Math.round((used / total) * 100)
  /** @param {number} kib */
  const size = (kib) =>
    total < 1024 * 1024 ? (kib / 1024).toFixed(1) + ' MiB' : (kib / 1024 / 1024).toFixed(1) + ' GiB'
  return { percent, used: size(used), total: size(total) }
}

/** @param {import('../../api').PluginAPI} api */
async function activate(api) {
  const title = '主机内存'
  const item = api.status.create({
    id: 'memory',
    location: 'sidebar.footer',
    title,
    icon: { type: 'spinner' },
  })
  await item.ready

  /**
   * @param {import('../../api').StatusIcon} icon
   * @param {import('../../api').StatusDisplayBlock[]} content
   */
  function show(icon, content, authorized = true) {
    return item.update({
      icon,
      tooltip: { title, content },
      onClick: {
        type: 'popover',
        title,
        content: [
          ...content,
          {
            type: 'button',
            title: authorized ? '立即刷新' : '授权并刷新',
            command: authorized ? 'refresh' : 'authorize',
          },
        ],
      },
    })
  }

  function unavailable() {
    return show({ type: 'text', text: '—', color: 'muted' }, [
      { type: 'text', text: '暂时无法读取主机内存' },
    ])
  }

  let reading = false
  /** @param {import('../../api').HostInfo} host */
  async function refresh(host) {
    if (!host.authorized) {
      return show(
        { type: 'icon', name: 'chart', color: 'muted' },
        [{ type: 'text', text: '未授权读取 /proc/meminfo' }],
        false,
      )
    }
    if (reading) return
    reading = true
    try {
      const { percent, used, total } = memoryUsage(await api.host.readText('/proc/meminfo'))
      return show({ type: 'ring', value: percent, max: 100 }, [
        { type: 'row', label: '使用率', value: percent + '%' },
        { type: 'row', label: '已用 / 总计', value: used + ' / ' + total },
        { type: 'row', label: '更新于', value: new Date().toLocaleTimeString('zh-CN') },
      ])
    } catch {
      return unavailable()
    } finally {
      reading = false
    }
  }

  // The host sends an initial snapshot and another one after authorization.
  api.host.onChange(refresh)
  api.commands.register('authorize', async () => {
    const host = await api.host.current()
    if (host.authorized) await refresh(host)
    else await api.host.authorize()
  })
  const refreshCurrent = async () => {
    try {
      return refresh(await api.host.current())
    } catch {
      return unavailable()
    }
  }
  api.commands.register('refresh', refreshCurrent)
  setInterval(refreshCurrent, 60_000)
}
