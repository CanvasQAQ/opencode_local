import { Terminal } from 'lucide-react'
import { defaultEngine } from '../desktop/engines.cjs'

export function EngineMark({ engine = defaultEngine, decorative }) {
  return (
    <i
      className="engineMark"
      title={engine.label}
      role="img"
      aria-label={engine.label}
      aria-hidden={decorative}
    >
      <EngineIcon engine={engine.value} />
    </i>
  )
}

// The surrounding control supplies the engine's accessible name or description.
export default function EngineIcon({ engine, size = 14 }) {
  const props = { className: 'engineIcon', width: size, height: size, 'aria-hidden': true }
  if (engine === 'cursor')
    return (
      <svg {...props} viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 1 22 6.7v10.6L12 23V12L2 6.7Z" opacity=".42" />
        <path d="M2 6.7 12 12 22 6.7 12 23 2 17.3Z" />
        <path d="M12 12 22 6.7 12 23Z" fill="var(--bg)" opacity=".5" />
      </svg>
    )
  if (engine === 'opencode')
    return (
      <svg {...props} viewBox="0 0 24 24" fill="currentColor">
        <path fillRule="evenodd" d="M3 2h18v20H3zM7 6v12h10V6z" />
        <path d="M7 12h10v6H7z" opacity=".42" />
      </svg>
    )
  return <Terminal {...props} size={size} />
}
