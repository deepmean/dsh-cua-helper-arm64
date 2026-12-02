const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const load = () => import('../index.js')

test('detectRuntime accepts Windows Desktop Runtime 10', async () => {
  const { detectRuntime } = await load()
  const result = await detectRuntime(async () => 'Microsoft.WindowsDesktop.App 10.0.15 [C:\\Program Files\\dotnet]')
  assert.deepEqual(result, { installed: true, version: '10.0.15' })
})

test('repository root is directly installable as a DSH bundle', async () => {
  const root = JSON.parse(await readFile(join(__dirname, '../../package.json'), 'utf8'))
  assert.equal(root.name, '@deepmean/dsh-cua-helper-setup')
  assert.equal(root.main, './plugin/index.js')
  assert.equal(root.dsh.bundle.patch, './plugin/cordis.patch.yml')
  assert.ok(root.files.includes('plugin'))
})

test('detectRuntime rejects plain runtime and older desktop runtime', async () => {
  const { detectRuntime } = await load()
  const result = await detectRuntime(async () => [
    'Microsoft.NETCore.App 10.0.15 [C:\\Program Files\\dotnet]',
    'Microsoft.WindowsDesktop.App 9.0.12 [C:\\Program Files\\dotnet]',
  ].join('\n'))
  assert.deepEqual(result, { installed: false })
})

test('isSupportedHost gates Windows ARM64', async () => {
  const { isSupportedHost } = await load()
  assert.equal(isSupportedHost('win32', 'arm64'), true)
  assert.equal(isSupportedHost('win32', 'x64'), false)
  assert.equal(isSupportedHost('darwin', 'arm64'), false)
})

test('configureWindowsProvider preserves existing config', async () => {
  const { configureWindowsProvider } = await load()
  const calls = []
  const entry = { options: { id: 'cua-windows', config: { agentPreset: 'ptc', timeoutMs: 123 } } }
  const editor = { editRow: async (currentEntry, change) => calls.push([currentEntry, change(currentEntry.options.config)]) }
  await configureWindowsProvider(editor, entry, 'C:\\Users\\ubs\\.dsh\\cua-helper\\win-arm64\\dsh-cua-windows.exe')
  assert.deepEqual(calls[0][1], { agentPreset: 'ptc', timeoutMs: 123, helperPath: 'C:\\Users\\ubs\\.dsh\\cua-helper\\win-arm64\\dsh-cua-windows.exe' })
})

test('setup entry matching accepts the composed include id', async () => {
  const { findWindowsProviderEntry } = await load()
  const entry = { options: { id: 'include:cua-windows' } }
  assert.equal(findWindowsProviderEntry([entry]), entry)
})

test('waitForWindowsProvider retries until the loader entry appears', async () => {
  const { waitForWindowsProvider } = await load()
  const entry = { options: { id: 'include:cua-windows' } }
  let reads = 0
  const result = await waitForWindowsProvider(() => ++reads < 3 ? [] : [entry], {
    attempts: 4,
    delayMs: 0,
    delay: async () => {},
  })
  assert.equal(result, entry)
  assert.equal(reads, 3)
})

test('registerSetupCommand exposes one user-invoked setup command', async () => {
  const { registerSetupCommand } = await load()
  let definition
  let runs = 0
  const ctx = { commands: { register: value => { definition = value; return () => {} } } }
  registerSetupCommand(ctx, async () => { runs++; return { helperPath: 'C:\\helper.exe' } })
  assert.equal(definition.name, 'cua-helper-setup')
  assert.equal(runs, 0)
  assert.deepEqual(await definition.handler({ signal: new AbortController().signal }), {
    kind: 'success', text: 'CUA helper configured: C:\\helper.exe',
  })
  assert.equal(runs, 1)
})

test('setup command reports missing Runtime download link', async () => {
  const { registerSetupCommand, RUNTIME_URL } = await load()
  let definition
  const ctx = { commands: { register: value => { definition = value; return () => {} } } }
  registerSetupCommand(ctx, async () => { throw new Error(`Install Runtime: ${RUNTIME_URL}`) })
  assert.deepEqual(await definition.handler({ signal: new AbortController().signal }), {
    kind: 'error', text: `Install Runtime: ${RUNTIME_URL}`,
  })
})

test('verifyManifest rejects a digest mismatch', async () => {
  const { verifyManifest } = await load()
  const root = await mkdtemp(join(tmpdir(), 'cua-helper-test-'))
  await mkdir(join(root, 'nested'))
  await writeFile(join(root, 'nested', 'helper.txt'), 'actual')
  await assert.rejects(() => verifyManifest(root, { files: { 'nested/helper.txt': '00'.repeat(32) } }), /SHA-256 mismatch/)
  assert.equal(await readFile(join(root, 'nested', 'helper.txt'), 'utf8'), 'actual')
})

test('installHelper preserves the existing helper when the new archive is invalid', async () => {
  const { HELPER_RELATIVE_PATH, installHelper } = await load()
  const home = await mkdtemp(join(tmpdir(), 'cua-helper-install-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  await mkdir(current, { recursive: true })
  await writeFile(join(current, 'dsh-cua-windows.exe'), 'old-helper')
  await assert.rejects(() => installHelper({
    zipBytes: Buffer.from('archive'), home,
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), 'bad-helper')
      await writeFile(join(destination, 'cua-helper.json'), JSON.stringify({ executable: 'dsh-cua-windows.exe', files: { 'dsh-cua-windows.exe': '00'.repeat(32) } }))
    },
  }), /SHA-256 mismatch/)
  assert.equal(await readFile(join(current, 'dsh-cua-windows.exe'), 'utf8'), 'old-helper')
})

test('installHelper creates a missing helper parent directory', async () => {
  const { HELPER_RELATIVE_PATH, installHelper } = await load()
  const home = await mkdtemp(join(tmpdir(), 'cua-helper-cold-install-'))
  const payload = Buffer.from('new-helper')
  const digest = require('node:crypto').createHash('sha256').update(payload).digest('hex')
  const executable = await installHelper({
    zipBytes: Buffer.from('archive'), home,
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), payload)
      await writeFile(join(destination, 'cua-helper.json'), JSON.stringify({ executable: 'dsh-cua-windows.exe', files: { 'dsh-cua-windows.exe': digest } }))
    },
  })
  assert.equal(executable, join(home, HELPER_RELATIVE_PATH, 'dsh-cua-windows.exe'))
  assert.equal(await readFile(executable, 'utf8'), 'new-helper')
})

test('verifyArchiveDigest rejects an unpinned release archive', async () => {
  const { verifyArchiveDigest } = await load()
  assert.equal(verifyArchiveDigest(Buffer.from('payload'), '239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5'), true)
  assert.throws(() => verifyArchiveDigest(Buffer.from('payload'), '00'.repeat(32)), /release archive SHA-256 mismatch/)
})

test('release digest matches the published framework helper archive', async () => {
  const { RELEASE_SHA256 } = await load()
  assert.equal(RELEASE_SHA256, '43fbbf2c8c2e77c9871640d30307d1221449f1f41a6ff7f2503a0ff8697e217f')
})

test('release URL pins an immutable build tag', async () => {
  const { RELEASE_ZIP_URL } = await load()
  assert.match(RELEASE_ZIP_URL, /releases\/download\/cua-helper-build-46812970377-1\//)
})
