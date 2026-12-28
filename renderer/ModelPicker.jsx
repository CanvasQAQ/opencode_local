import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Search, RefreshCw } from 'lucide-react'
import { getModelDisplayName } from '@/lib/modelDisplay'
import { modelVariantNames } from '@/lib/modelVariants'
import './model-picker.css'

const levels = {
  '': '默认',
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}
const levelName = (key) => (Object.hasOwn(levels, key) ? levels[key] : key)

function ModelList({ models, selected, variant, change, done, discovery }) {
  const [query, search] = useState('')
  const list = useRef(null)
  const current = useRef(null)
  const terms = query.toLowerCase().trim().split(/\s+/)
  const groups = new Map()
  const manual = query.trim()
  for (const model of models) {
    // Grouped CLI variants remain searchable by their exact ID or name.
    if (discovery && model.base && !manual) continue
    const name = getModelDisplayName(model)
    const text = (name + ' ' + model.key).toLowerCase()
    if (!terms.every((word) => text.includes(word))) continue
    if (!groups.has(model.providerID)) groups.set(model.providerID, [])
    groups.get(model.providerID).push({ model, name })
  }
  const custom = !groups.size && discovery?.valid?.(manual)

  useLayoutEffect(() => {
    if (current.current) current.current.scrollIntoView({ block: 'nearest' })
    else list.current.scrollTop = 0
  }, [query, selected?.key])

  function navigate(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const typing = e.target.tagName === 'INPUT'
    const row = e.target.closest('.modelRow')
    if (!typing && !row) return
    if (!typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const buttons = Array.from(row.querySelectorAll('button'))
      const step = e.key === 'ArrowRight' ? 1 : -1
      buttons[buttons.indexOf(e.target) + step]?.focus()
      e.preventDefault()
      return
    }
    if (typing && e.key === 'Enter') {
      e.preventDefault()
      const target = !query.trim() && current.current ? current.current : list.current
      const choice = target.querySelector('.modelChoice')
      choice?.focus()
      choice?.click()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const rows = [
      e.currentTarget.querySelector('input'),
      ...list.current.querySelectorAll('.modelChoice'),
    ]
    const index = typing ? 0 : rows.indexOf(row.querySelector('.modelChoice'))
    rows[(index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus()
  }

  return (
    <div onKeyDown={navigate}>
      <div className="modelSearch">
        <Search size={15} aria-hidden="true" />
        <input
          autoFocus
          aria-label="搜索模型"
          placeholder={discovery?.valid ? '搜索模型或输入模型 ID' : '搜索模型'}
          value={query}
          onChange={(e) => search(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        {discovery && (
          <button
            className="icon"
            type="button"
            aria-label="刷新模型列表"
            title="刷新模型列表"
            disabled={discovery.loading || !discovery.refresh}
            onClick={discovery.refresh}
          >
            <RefreshCw size={14} className={discovery.loading ? 'spin' : ''} />
          </button>
        )}
      </div>
      <div className="modelList" ref={list}>
        {!groups.size && !custom && (
          <div role="status">{models.length ? '未找到模型' : '暂无可用模型'}</div>
        )}
        {Array.from(groups, ([provider, items]) => (
          <div key={provider} role="group" aria-label={provider}>
            <div className="modelProvider">{provider}</div>
            {items.map(({ model, name }) => {
              const active = model.key === selected?.key
              const variants = active ? modelVariantNames(model) : []
              return (
                <div className="modelRow" key={model.key} ref={active ? current : null}>
                  <button
                    type="button"
                    className="modelChoice"
                    title={model.key}
                    aria-pressed={active}
                    onClick={(e) => {
                      if (active && variants.length && e.detail === 0) {
                        current.current.querySelector('.modelEffort [aria-pressed="true"]')?.focus()
                        return
                      }
                      if (!active) change({ model: model.key, variant: '' })
                      if (!modelVariantNames(model).length || active) done()
                    }}
                  >
                    <span>{name}</span>
                    {active && <Check size={15} aria-hidden="true" />}
                  </button>
                  {!!variants.length && (
                    <div className="modelEffort" role="group" aria-label="思考强度">
                      {['', ...variants].map((key) => (
                        <button
                          key={key}
                          type="button"
                          title={key || '跟随模型默认设置'}
                          aria-pressed={key === variant}
                          onClick={() => {
                            change({ model: model.key, variant: key })
                            done()
                          }}
                        >
                          {levelName(key)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
        {custom && (
          <div className="modelRow">
            <button
              className="modelChoice"
              type="button"
              onClick={() => {
                change({ model: manual, variant: '' })
                done()
              }}
            >
              <span>使用模型 ID「{manual}」</span>
            </button>
          </div>
        )}
        {!manual && discovery && (discovery.loading || discovery.unavailable) && (
          <div role="status">
            {discovery.loading
              ? '正在读取模型…'
              : discovery.issue ||
                (discovery.valid ? '列表暂不可用，可输入模型 ID' : '当前 CLI 不支持切换模型')}
          </div>
        )}
      </div>
    </div>
  )
}

export default function ModelPicker({
  models,
  ready,
  selected,
  model,
  variant,
  change,
  focus,
  discovery,
}) {
  const id = useId()
  const popup = useRef(null)
  const [open, setOpen] = useState(false)
  const name = selected
    ? getModelDisplayName(selected)
    : model
      ? '原模型不可用'
      : ready
        ? '选择模型'
        : '加载模型…'
  const effort = modelVariantNames(selected).length ? levelName(variant) : ''
  function done() {
    popup.current.hidePopover()
    focus()
  }
  return (
    <>
      <button
        type="button"
        className="modelTrigger"
        ref={discovery?.trigger}
        value={model}
        aria-label={discovery?.label || '模型与思考强度'}
        aria-description={[name, effort, model].filter(Boolean).join('，')}
        title={[model || name, effort && '思考强度 · ' + effort].filter(Boolean).join('\n')}
        popoverTarget={id}
      >
        <span>{selected?.shortName || name}</span>
        {effort && <span className="dim">{effort}</span>}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <section
        ref={popup}
        id={id}
        className="modelPopup"
        popover="auto"
        aria-label="模型选择"
        onToggle={(e) => setOpen(e.newState === 'open')}
      >
        {open && <ModelList {...{ models, selected, variant, change, done, discovery }} />}
      </section>
    </>
  )
}
