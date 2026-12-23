// Keep high-frequency message changes local to the active transcript.
export function signal() {
  const listeners = new Set()
  let version = 0
  return {
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    version: () => version,
    changed() {
      version++
      for (const fn of listeners) fn()
    },
  }
}
