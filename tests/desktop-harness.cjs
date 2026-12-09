'use strict'
// Test-only native-dialog double. This file is never included in the portable package.
/* global process */
const { dialog } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
let confirmations = 0
dialog.showMessageBox = async (_window, options) => {
  const value = options || _window
  if (
    value.title === 'Choose a SURAKSHA installation' ||
    value.title === 'Confirm NEW local installation'
  ) {
    confirmations++
    writeFileSync(
      join(process.env.SURAKSHA_DESKTOP_TEST_ROOT, 'native-confirmations.json'),
      JSON.stringify({ confirmations }),
    )
    return { response: 0 }
  }
  throw new Error('Unexpected native dialog in isolated desktop test.')
}
dialog.showOpenDialog = async () => {
  throw new Error('No physical device or existing user installation is selected in tests.')
}
require('../desktop/main.cjs')
module.exports = { confirmations: () => confirmations }
