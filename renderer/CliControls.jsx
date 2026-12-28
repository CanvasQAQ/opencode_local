import { useEffect, useId, useMemo, useState } from 'react'
import { ChartNoAxesColumn, LoaderCircle } from 'lucide-react'
import ModelPicker from './ModelPicker'
import Select from './Select'
import './cli-controls.css'

export function CliChoices({ engine, catalog, draft, change, focus, refresh, modelTrigger }) {
  const models = useMemo(() => {
    const choices = catalog?.model === false ? [] : catalog?.models || []
    const current = choices.find((item) => item.current) || choices.find((item) => item.default)
    const rows = [
      {
        key: '',
        name: '跟随 CLI 默认' + (current ? ' · ' + current.name : ''),
        shortName: current ? '默认 · ' + current.name : '默认模型',
      },
      ...choices,
    ]
    if (draft.model && !choices.some((item) => item.key === draft.model))
      rows.push({ key: draft.model, name: draft.model })
    return rows.map((item) => ({ ...item, id: item.key, providerID: engine.label }))
  }, [engine, catalog, draft.model])
  const selected = models.find((m) => m.key === draft.model) || models[0]
  const group = selected.base && models.find((m) => m.key === selected.base)
  const modes = engine.modes.map((mode) =>
    catalog?.modes === false && mode.value !== 'agent'
      ? { ...mode, disabled: true, detail: '当前 CLI 不支持' }
      : mode,
  )
  return (
    <>
      <Select
        label={engine.label + ' 模式'}
        value={draft.agent || 'agent'}
        options={modes}
        onChange={(agent) => {
          change({ agent })
          focus()
        }}
      />
      <ModelPicker
        models={models}
        selected={group || selected}
        ready
        model={draft.model}
        variant={selected.effort || ''}
        change={({ model, variant }) => {
          const id = variant ? models.find((m) => m.key === model)?.variants?.[variant] : model
          if (id !== undefined) change({ model: id })
        }}
        focus={focus}
        discovery={{
          label: engine.label + ' 模型',
          trigger: modelTrigger,
          valid: catalog?.model === false ? undefined : engine.validModel,
          loading: catalog?.loading,
          unavailable: catalog?.unavailable,
          issue: catalog?.issue,
          refresh,
        }}
      />
    </>
  )
}

const phaseLabels = {
  starting: '正在启动',
  thinking: '正在思考',
  working: '正在处理',
  writing: '正在生成回复',
}

function toolLabel(tool) {
  const name = tool.tool
  if (/^(read|ls|list|view)/i.test(name)) return '正在读取'
  if (/^(edit|write|delete|apply|replace|multiEdit)/i.test(name)) return '正在修改'
  if (/grep|glob|search|find/i.test(name)) return '正在搜索'
  if (/todo/i.test(name)) return '正在更新任务'
  if (/^create_?plan$/i.test(name)) return '正在制定计划'
  if (/^(task|subagent)$/i.test(name)) return '正在处理子任务'
  if (/^mcp/i.test(name)) return '正在调用 MCP 工具'
  if (/^(shell|bash|terminal|runTerminalCommand|run_terminal_cmd|exec)$/i.test(name))
    return '正在执行'
  return '正在调用 ' + name
}

function duration(ms) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return seconds + ' 秒'
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒'
}

export function CliActivity({ turn, stopping, engine }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const { phase, tool, count } = turn.activity()
  const title = stopping
    ? '正在停止'
    : tool
      ? [toolLabel(tool), tool.state.title].filter(Boolean).join(' ')
      : phaseLabels[phase] + (phase === 'starting' ? ' ' + engine.label : '')
  return (
    <div className="running row cliActivity">
      <LoaderCircle size={14} className="spin" />
      <span role="status" title={title}>
        {title}
      </span>
      {!stopping && count > 1 && <small>{count} 项并行</small>}
      <time>{duration(Math.max(0, now - turn.info.started))}</time>
    </div>
  )
}

export function CliUsage({ info, engine }) {
  const id = useId()
  if (!info) return null
  const tokens = info.tokens || {}
  const details = [
    ['模型', info.actualModel || info.model || 'CLI 默认'],
    ['模式', engine.modes.find((m) => m.value === info.mode)?.label],
    [
      '耗时',
      info.duration != null
        ? info.duration < 1000
          ? '< 1 秒'
          : duration(info.duration)
        : undefined,
    ],
    ['工具调用', info.toolCount],
    ['输入 tokens', tokens.input],
    ['输出 tokens', tokens.output],
    ['推理 tokens', tokens.reasoning],
    ['读取缓存', tokens.read],
    ['写入缓存', tokens.write],
    ['总计 tokens', tokens.total],
  ]
  return (
    <>
      <button
        type="button"
        className="icon usageTrigger"
        aria-label="本轮详情"
        title="本轮详情"
        popoverTarget={id}
      >
        <ChartNoAxesColumn size={16} />
      </button>
      <section className="usagePopup cliUsage" id={id} aria-label="本轮详情" popover="auto">
        <strong>{engine.label} · 本轮详情</strong>
        <dl>
          {details.map(
            ([label, value]) =>
              value != null && (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value.toLocaleString('zh-CN')}</dd>
                </div>
              ),
          )}
        </dl>
      </section>
    </>
  )
}
