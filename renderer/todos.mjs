// The server sends an ordered snapshot, without stable item IDs. A session's
// busy/idle state controls motion only, never the number of completed tasks.
export function todoProgress(items) {
  if (!Array.isArray(items) || !items.length || items.some((t) => typeof t?.content !== 'string'))
    return null
  const completed = items.filter((t) => t.status === 'completed').length
  const cancelled = items.filter((t) => t.status === 'cancelled').length
  const current = items.findIndex((t) => t.status === 'in_progress')
  const index = current >= 0 ? current : items.findIndex((t) => t.status === 'pending')
  const finished = completed + cancelled === items.length
  let title = '任务进度'
  if (current >= 0) title = items[current].content
  else if (index >= 0) title = (completed ? '下一项' : '待开始') + ' · ' + items[index].content
  else if (finished)
    title = !cancelled
      ? '全部任务已完成'
      : !completed
        ? '全部任务已取消'
        : '任务已结束 · 已取消 ' + cancelled + ' 项'
  return { items, completed, cancelled, current, index, finished, title }
}
