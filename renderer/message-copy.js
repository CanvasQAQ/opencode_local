import './message-copy.css'

// Keep controls outside the scrollable area and leave their text content empty.
// Selecting Markdown by hand must not pick up action labels or feedback.
export function addCopyButtons(root) {
  const labels = { TABLE: '复制表格', PRE: '复制代码块', CODE: '复制行内代码' }
  root.querySelectorAll('table, pre, :not(pre) > code').forEach((el) => {
    if (el.closest('a, button')) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'copy-fragment'
    button.title = labels[el.tagName]
    button.setAttribute('aria-label', button.title)
    if (el.tagName === 'CODE') {
      el.append(button)
      return
    }
    const wrapper = document.createElement('div')
    wrapper.className = el.tagName === 'TABLE' ? 'copy-table' : 'copy-block'
    el.replaceWith(wrapper)
    wrapper.append(el, button)
  })
}

async function copyTable(table) {
  // Only rebuild the grid and cell text. Never publish live links, styles,
  // local file paths from data attributes or other chat UI to the clipboard.
  const grid = document.createElement('table')
  const text = Array.from(table.rows, (row) => {
    const tr = grid.insertRow()
    return Array.from(row.cells, (cell) => {
      const value = cell.innerText
      const clean = document.createElement(cell.localName)
      clean.textContent = value
      tr.append(clean)
      return value.replace(/[\t\r\n]+/g, ' ')
    }).join('\t')
  }).join('\n')
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([grid.outerHTML], { type: 'text/html' }),
      }),
    ])
  } catch {
    await navigator.clipboard.writeText(text)
  }
}

function copyFragment(button) {
  const target = button.parentElement.matches('code')
    ? button.parentElement
    : button.previousElementSibling
  if (target.matches('table')) return copyTable(target)
  // Marked terminates fenced code with a newline. Do not paste an
  // extra Enter into a terminal. Leave tool output and indentation alone.
  const value = target.matches('pre:has(> code)')
    ? target.textContent.replace(/\n$/, '')
    : target.textContent
  return navigator.clipboard.writeText(value)
}

const feedback = new WeakMap()
export async function copyContent(button, markdown) {
  try {
    if (markdown === undefined) await copyFragment(button)
    else await navigator.clipboard.writeText(markdown)
    button.dataset.result = 'success'
    button.title = '已复制'
  } catch {
    button.dataset.result = 'error'
    button.title = '无法复制'
  }
  button.setAttribute('aria-description', button.title)
  clearTimeout(feedback.get(button))
  feedback.set(
    button,
    setTimeout(() => {
      delete button.dataset.result
      button.removeAttribute('aria-description')
      button.title = button.getAttribute('aria-label')
    }, 1500),
  )
}
