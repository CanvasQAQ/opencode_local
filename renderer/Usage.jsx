import { useId, useRef, useState } from 'react'
import { ChevronDown, Minimize2 } from 'lucide-react'
import { contextUsage, sessionCost } from './usage.mjs'
import './usage.css'

const number = (n) => n.toLocaleString('en-US')
const money = (n) =>
  n === null
    ? '未提供'
    : n > 0 && n < 0.0001
      ? '<$0.0001'
      : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })

function SessionPrice({ d, sessionID }) {
  const { children, cost, partial, estimated } = sessionCost(d, sessionID)
  return (
    <div className="usagePrice">
      <div className="row">
        {estimated ? '预估费用' : '会话费用'}
        <span className="spacer" />
        {partial && cost !== null && <small>部分</small>}
        {money(cost)}
      </div>
      {children > 0 && <small>含 {children} 个子会话的已知费用</small>}
    </div>
  )
}

export default function Usage({ d, sessionID, selected, compact, disabled }) {
  const id = useId()
  const popup = useRef()
  const [open, setOpen] = useState(false)
  const { tokens, limit, percent, compacted, outputLimit } = contextUsage(d, sessionID, selected)
  const used = percent === null ? '' : (percent < 1 ? '<1' : Math.floor(percent)) + '%'
  const total = tokens.total
    ? number(tokens.total) + (limit ? ' / ' + number(limit) : '') + ' tokens'
    : ''
  const status = compacted ? '已压缩' : tokens.total ? total : '暂无用量'
  const hint = used ? '上下文已用 ' + used : '上下文 · ' + status
  const level = percent >= 100 ? 'full' : percent >= 85 ? 'high' : undefined

  return (
    <>
      <button
        type="button"
        className="icon usageTrigger"
        data-level={level}
        popoverTarget={id}
        interestfor={open ? undefined : id + '-hint'}
        aria-label="上下文与费用"
        aria-description={hint}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 18 18"
          fill="none"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle
            cx="9"
            cy="9"
            r="7"
            stroke="var(--muted)"
            opacity=".44"
            strokeDasharray={used ? undefined : '2.4 2'}
          />
          {used && (
            <circle
              cx="9"
              cy="9"
              r="7"
              stroke="currentColor"
              strokeLinecap="round"
              transform="rotate(-90 9 9)"
              pathLength="100"
              strokeDasharray={Math.min(percent, 100) + ' 100'}
            />
          )}
        </svg>
      </button>
      {!open && (
        <span id={id + '-hint'} role="tooltip" popover="hint" className="usageHint">
          {hint}
        </span>
      )}
      <section
        className="usagePopup"
        aria-label="用量详情"
        popover="auto"
        ref={popup}
        id={id}
        data-level={level}
        onBeforeToggle={(e) => setOpen(e.newState === 'open')}
      >
        <div className="row">
          <strong>上下文</strong>
          <span className="spacer" />
          {used || (tokens.total ? '' : status)}
        </div>
        {used && <progress aria-label="上下文占用" max={100} value={Math.min(100, percent)} />}
        {tokens.total > 0 ? (
          <details>
            <summary className="row" aria-label="Token 明细" aria-description={total}>
              {total}
              <ChevronDown size={14} />
            </summary>
            <dl>
              {[
                ['输入', tokens.input],
                ['输出', tokens.output],
                ['推理', tokens.reasoning],
                ['缓存读取', tokens.read],
                ['缓存写入', tokens.write],
                ['输出上限', outputLimit || null],
              ].map(
                ([name, value]) =>
                  value !== null && (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{number(value)}</dd>
                    </div>
                  ),
              )}
            </dl>
          </details>
        ) : (
          <div className="dim">
            {limit > 0 && <div>上下文上限 {number(limit)}</div>}
            {outputLimit > 0 && <div>输出上限 {number(outputLimit)}</div>}
          </div>
        )}
        {open && <SessionPrice d={d} sessionID={sessionID} />}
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
