const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

const workflow = readFileSync(require('node:path').join(__dirname, '.github/workflows/build-windows-arm64.yml'), 'utf8')

assert.match(workflow, /--runtime win-arm64/)
assert.match(workflow, /--self-contained false/)
assert.match(workflow, /PipeOptions\.Asynchronous \\| PipeOptions\.CurrentUserOnly/)
assert.match(workflow, /cua-helper-win-arm64-framework\.zip/)
assert.match(workflow, /gh release upload/)
assert.doesNotMatch(workflow, /--self-contained true/)
