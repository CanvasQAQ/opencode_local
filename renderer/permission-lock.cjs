function keyOf(directory, item) {
  return [directory, item.sessionID, item.id].join('\0')
}
// Manual replies may take over an unsubmitted check, never a POST in flight.
function claimManual(attempts, key) {
  const old = attempts.get(key)
  if (old?.posting || old?.done) return false
  old?.cancel?.()
  attempts.set(key, { posting: true })
  return true
}
module.exports = { keyOf, claimManual }
