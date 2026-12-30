'use strict'

// Shared by the SSH client and the workspace reads immediately after sign-in.
const waitOptions = [15, 30, 60, 120]
const waitSeconds = (seconds) => (waitOptions.includes(seconds) ? seconds : 30)

module.exports = { waitOptions, waitSeconds }
