import { useId, useMemo } from 'react'
import { ChartNoAxesColumn } from 'lucide-react'
import { formatDuration } from './turn-activity.mjs'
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

export function cliPhase(turn, engine) {
  const { phase } = turn.activity()
  return phaseLabels[phase] + (phase === 'starting' ? ' ' + engine.label : '')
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
          : formatDuration(info.duration)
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
