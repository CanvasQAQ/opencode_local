import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import './effort-card.css'

function EffortTrack({ options, index, full }) {
  if (!full) {
    return (
      <div className="effortTrack" aria-hidden="true">
        {options.map(({ value }, i) => (
          <i key={value} data-filled={i < index || undefined} />
        ))}
      </div>
    )
  }
  return (
    <div className="effortTrack" aria-hidden="true">
      <svg viewBox="0 0 228 24" preserveAspectRatio="none" fill="white">
        <g opacity=".52">
          <circle cx="8" cy="18" r=".8" />
          <circle cx="16" cy="8" r="1.1" />
          <circle cx="28" cy="18" r=".75" />
          <circle cx="47" cy="17" r="1.1" />
          <circle cx="59" cy="7" r=".85" />
          <circle cx="87" cy="12" r=".9" />
          <circle cx="115" cy="14" r=".85" />
          <circle cx="138" cy="16" r=".8" />
          <circle cx="158" cy="16" r="1.2" />
          <circle cx="179" cy="11" r=".8" />
          <circle cx="197" cy="6" r=".7" />
        </g>
        <g opacity=".85">
          <circle cx="13" cy="19" r="1.2" />
          <circle cx="70" cy="8" r="1.2" />
          <circle cx="76" cy="6" r="1.3" />
          <circle cx="95" cy="5" r="1.1" />
          <circle cx="106" cy="13" r="1.15" />
          <circle cx="111" cy="11" r=".85" />
          <circle cx="145" cy="13" r="1" />
          <circle cx="150" cy="16" r="1.25" />
          <circle cx="167" cy="13" r="1.1" />
          <circle cx="190" cy="17" r=".85" />
        </g>
      </svg>
    </div>
  )
}

export default function EffortCard({
  name,
  options,
  index,
  listId,
  listing,
  select,
  showModels,
  closeModels,
  done,
}) {
  const slider = useRef(null)
  const [pointer, setPointer] = useState(false)
  const max = options.length - 1
  const level = options[index]
  const full = index === max && level.value !== 'none'
  useLayoutEffect(() => {
    if (!listing) slider.current?.focus({ preventScroll: true })
  }, [listing])

  return (
    <div className="effortCard">
      <button
        type="button"
        className="effortModel"
        aria-label="选择模型"
        aria-description={name}
        title={name}
        aria-haspopup="listbox"
        aria-expanded={!!listing}
        aria-controls={listing ? listId : undefined}
        onClick={listing ? (level ? closeModels : done) : showModels}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' && !listing) {
            e.preventDefault()
            showModels()
          }
        }}
      >
        <span>{name}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      {level && (
        <div className="effortRow" data-full={full || undefined}>
          <div className="effortRail" style={{ '--position': index / max }}>
            <EffortTrack {...{ options, index, full }} />
            <input
              ref={slider}
              type="range"
              aria-label="思考强度"
              aria-valuetext={level.label}
              min={0}
              max={max}
              step={1}
              value={index}
              onChange={(e) => select(options[e.currentTarget.valueAsNumber].value)}
              data-pointer={pointer || undefined}
              onPointerDown={() => setPointer(true)}
              onFocus={closeModels}
              onBlur={() => setPointer(false)}
              onKeyDown={(e) => {
                setPointer(false)
                if (e.key !== 'Enter') return
                e.preventDefault()
                done()
              }}
            />
          </div>
          <span className="effortTitle" title={level.label}>
            {level.label}
          </span>
        </div>
      )}
    </div>
  )
}
