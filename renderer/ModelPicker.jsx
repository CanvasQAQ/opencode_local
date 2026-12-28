import { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, RefreshCw, Search } from 'lucide-react'
import { getModelDisplayName } from '@/lib/modelDisplay'
import { effortOptions, modelGroups } from './model-options.mjs'
import EffortCard from './EffortCard'
import './model-picker.css'

function ModelList({ id, models, selected, model, choose, discovery }) {
  const flyout = useRef(null)
  const input = useRef(null)
  const [searchHeight, setSearchHeight] = useState()
  const [query, search] = useState('')
  const [cursor, highlight] = useState()
  const catalog = useMemo(
    () => models.map((item) => ({ ...item, name: getModelDisplayName(item) })),
    [models],
  )
  const groups = useMemo(() => modelGroups(catalog, query, discovery), [catalog, query, discovery])
  const rows = groups.flatMap((group) => group.items)
  const current =
    rows.find((r) => r.model.key === model) || rows.find((r) => r.model.key === selected?.key)
  const active = rows.find((r) => r.model.key === cursor) || (!query.trim() && current) || rows[0]
  const activeId = active && id + '-' + rows.indexOf(active)
  useLayoutEffect(() => {
    input.current.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, query])

  function navigate(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (active && !e.repeat) choose(active.model)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!active) return
      const next = rows.indexOf(active) + (e.key === 'ArrowDown' ? 1 : -1)
      highlight(rows[(next + rows.length) % rows.length].model.key)
    }
  }

  let rowIndex = 0
  return (
    <div className="modelFlyout" ref={flyout} style={{ height: query ? searchHeight : undefined }}>
      <div className="modelSearch">
        <Search size={16} aria-hidden="true" />
        <input
          ref={input}
          role="combobox"
          aria-label="搜索模型"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          placeholder={discovery?.valid ? '搜索模型或输入模型 ID' : '搜索模型'}
          value={query}
          onChange={(e) => {
            // Keep the search box under the pointer while the results shrink.
            if (!query) setSearchHeight(flyout.current.getBoundingClientRect().height)
            search(e.target.value)
            highlight(undefined)
          }}
          onKeyDown={navigate}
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
            onClick={() => {
              input.current.focus()
              discovery.refresh()
            }}
          >
            <RefreshCw size={14} className={discovery.loading ? 'spin' : ''} />
          </button>
        )}
      </div>
      <div className="ui-select-list" id={id} role="listbox" aria-label="模型">
        {groups.map(({ provider, items }) => {
          const label = items[0].model.providerName || provider
          return (
            <div key={provider} role="group" aria-label={label}>
              {groups.length > 1 && (
                <div className="modelProvider" title={provider}>
                  {label}
                </div>
              )}
              {items.map((item) => {
                const { model: candidate, name } = item
                return (
                  <div
                    key={candidate.key}
                    id={id + '-' + rowIndex++}
                    role="option"
                    title={candidate.key || name}
                    aria-description={candidate.key || undefined}
                    aria-selected={current === item}
                    data-active={active === item || undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerMove={() => highlight(candidate.key)}
                    onClick={() => choose(candidate)}
                  >
                    <span>{name}</span>
                    {current === item && <Check size={15} aria-hidden="true" />}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
      {!rows.length && <div role="status">{models.length ? '未找到模型' : '暂无可用模型'}</div>}
      {!query.trim() && discovery && (discovery.loading || discovery.unavailable) && (
        <div role="status">
          {discovery.loading
            ? '正在读取模型…'
            : discovery.issue ||
              (discovery.valid ? '列表暂不可用，可输入模型 ID' : '当前 CLI 不支持切换模型')}
        </div>
      )}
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
  const listId = useId()
  const trigger = useRef(null)
  const popup = useRef(null)
  const [open, setOpen] = useState(false)
  const [listing, setListing] = useState(null)
  const name = selected
    ? getModelDisplayName(selected)
    : model
      ? '原模型不可用'
      : ready
        ? '选择模型'
        : '加载模型…'
  const options = effortOptions(selected)
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === (variant || '')),
  )
  const strength = options[index]?.label

  function showModels() {
    const inside = popup.current.matches(':popover-open')
    setListing(inside ? 'nested' : 'direct')
    if (!inside) trigger.current.click()
  }
  useImperativeHandle(discovery?.trigger, () => ({ showModels }), [])

  function choose(candidate) {
    // Cursor can have both an effort-specific ID and a visible base model.
    if (!candidate.key || (candidate.key !== selected?.key && candidate.key !== model))
      change({ model: candidate.key, variant: '' })
    if (effortOptions(candidate).length) setListing(null)
    else done()
  }

  function done() {
    popup.current.hidePopover()
    focus()
  }
  return (
    <>
      <button
        type="button"
        className="modelTrigger"
        ref={trigger}
        value={model}
        aria-label={discovery?.label || 'OpenCode 模型'}
        aria-description={[name, strength, model].filter(Boolean).join('，')}
        title={[model || name, strength && '思考强度 · ' + strength].filter(Boolean).join('\n')}
        popoverTarget={id}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            showModels()
          }
        }}
      >
        <span>{selected?.shortName || name}</span>
        {strength && <span className="modelStrength">{strength}</span>}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <section
        ref={popup}
        id={id}
        className="modelPopup"
        popover="auto"
        role="dialog"
        aria-label="模型选择"
        onBeforeToggle={(e) => {
          // Clear the search even when a quick reopen coalesces the two toggle events.
          if (e.newState === 'closed') {
            setOpen(false)
            setListing(null)
          }
        }}
        onToggle={(e) => {
          setOpen(e.newState === 'open')
          if (e.newState === 'open' && !options.length) setListing('direct')
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          const back = listing === 'nested' && options.length
          if (e.key !== 'Escape' && !(back && e.key === 'ArrowLeft' && e.target.value === ''))
            return
          e.stopPropagation()
          e.preventDefault()
          if (back) return setListing(null)
          popup.current.hidePopover()
          trigger.current.focus({ preventScroll: true })
        }}
        onBlur={(e) => {
          if (!e.relatedTarget || e.currentTarget.contains(e.relatedTarget)) return
          // A click on the trigger will toggle the popover itself after blur.
          if (e.relatedTarget === trigger.current && trigger.current.matches(':active')) return
          e.currentTarget.hidePopover()
        }}
      >
        {open && (
          <>
            <EffortCard
              {...{ name, options, index, listId, listing, showModels, done }}
              closeModels={() => setListing(null)}
              select={(variant) => change({ model: selected.key, variant })}
            />
            {listing && (
              <ModelList id={listId} {...{ models, selected, model, choose, discovery }} />
            )}
          </>
        )}
      </section>
    </>
  )
}
