import { useId, useRef } from 'react'
import { Minimize2 } from 'lucide-react'
import { usageFor } from './usage.mjs'
import './usage.css'

const number = (n) => n.toLocaleString('en-US')
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const money = (n) =>
  n === null
    ? '未提供'
    : n > 0 && n < 0.0001
      ? '<$0.0001'
      : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })

export default function Usage({ d, sessionID, selected, compact, disabled }) {
  const id = useId()
  const popup = useRef()
  const { tokens, limit, percent, compacted, children, cost, partial, estimated } = usageFor(
    d,
    sessionID,
    selected,
  )
  const usage = percent === null ? '' : (percent < 1 ? '<1' : Math.round(percent)) + '%'
  const label = compacted ? '已压缩' : tokens.total ? short.format(tokens.total) : '—'
  const price = (partial ? '部分 ' : '') + (estimated ? '≈' : '') + money(cost)
  return (
    <>
      <button
        className="usageTrigger"
        popoverTarget={id}
        aria-label="上下文与费用"
        title="查看上下文与费用"
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 16 16"
          fill="none"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6" stroke="var(--border)" />
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="currentColor"
            transform="rotate(-90 8 8)"
            pathLength="100"
            strokeDasharray={Math.min(percent ?? 0, 100) + ' 100'}
          />
        </svg>
        {label}
        {limit ? ' / ' + short.format(limit) : ''}
        {usage && ' · ' + usage}
        {cost > 0 && <span>{price}</span>}
      </button>
      <section className="usagePopup" aria-label="用量详情" popover="auto" ref={popup} id={id}>
        <div className="row">
          <strong>上下文</strong>
          <span className="spacer" />
          {usage}
        </div>
        <p>
          {compacted
            ? '已压缩，等待下一次统计'
            : tokens.total
              ? number(tokens.total) + (limit ? ' / ' + number(limit) : '') + ' tokens'
              : '等待服务端返回用量'}
        </p>
        <dl>
          {tokens.total > 0 &&
            [
              ['输入', tokens.input],
              ['输出', tokens.output],
              ['推理', tokens.reasoning],
              ['缓存读取', tokens.read],
              ['缓存写入', tokens.write],
            ].map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{number(value)}</dd>
              </div>
            ))}
          {selected?.limit?.output > 0 && (
            <div>
              <dt>输出上限</dt>
              <dd>{number(selected.limit.output)}</dd>
            </div>
          )}
        </dl>
        <div className="row">
          <strong>{estimated ? '会话估算费用' : '会话费用'}</strong>
          <span className="spacer" />
          {cost === null ? '未提供' : price}
        </div>
        {!!children && <small>含 {children} 个子会话的已知费用</small>}
        {estimated && <small>按服务端提供的模型单价估算</small>}
        {partial && <small>{cost === null ? '缺少费用或模型单价' : '部分用量缺少计费数据'}</small>}
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            popup.current.hidePopover()
            compact()
          }}
        >
          <Minimize2 size={14} />
          压缩上下文
        </button>
      </section>
    </>
  )
}
