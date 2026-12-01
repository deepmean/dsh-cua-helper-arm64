const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

const sourcePath = process.argv[2]
if (!sourcePath) throw new Error('usage: node test-native-transport.cjs <native-transport.ts>')
const source = readFileSync(sourcePath, 'utf8')

assert.match(source, /stream\.connect\(endpoint\)/,
  'The provider must preserve the upstream Windows named-pipe socket call')
