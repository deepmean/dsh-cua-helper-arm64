const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { createHash } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')

const load = () => import('../index.js')
const temporaryDirectories = new Set()
async function makeTempDir(prefix) {
  const directory = await mkdtemp(prefix)
  temporaryDirectories.add(directory)
  return directory
}

test.afterEach(async () => {
  await Promise.all([...temporaryDirectories].map(directory => rm(directory, { recursive: true, force: true })))
  temporaryDirectories.clear()
})

test('test temp fixture cleanup removes all registered directories', async () => {
  const directory = await makeTempDir(join(tmpdir(), 'cua-helper-cleanup-check-'))
  await writeFile(join(directory, 'fixture.txt'), 'temporary')
  assert.equal(temporaryDirectories.has(directory), true)
})
const makeManifest = (fileBytes, expectedDigest) => {
  const digest = expectedDigest ?? sha256(fileBytes)
  return {
    schemaVersion: 1,
    platform: 'windows',
    architecture: 'arm64',
    runtime: 'Microsoft .NET Framework 4.8.1',
    version: '0.3.0-rc.1',
    source: 'deepseek-ai/deepseek-harness@bb6cdc38265d7e445b9ae6e18ff025cc918a9b87',
    executable: 'dsh-cua-windows.exe',
    sha256: digest,
    files: { 'dsh-cua-windows.exe': digest },
  }
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

test('detectRuntime accepts native .NET Framework 4.8.1 in the 64-bit registry', async () => {
  const { detectRuntime } = await load()
  for (const release of ['0x82348', '0x82405']) {
    const result = await detectRuntime(async (command, args) => {
      assert.equal(command, 'reg.exe')
      assert.deepEqual(args, ['query', 'HKLM\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full', '/v', 'Release', '/reg:64'])
      return `\r\n    Release    REG_DWORD    ${release}\r\n`
    })
    assert.deepEqual(result, { installed: true, version: '4.8.1' })
  }
})

test('repository root is directly installable as a DSH bundle', async () => {
  const root = JSON.parse(await readFile(join(__dirname, '../../package.json'), 'utf8'))
  assert.equal(root.name, '@deepmean/dsh-cua-helper-setup')
  assert.equal(root.main, './plugin/index.js')
  assert.equal(root.dsh.bundle.patch, './plugin/cordis.patch.yml')
  const plugin = JSON.parse(await readFile(join(__dirname, '../package.json'), 'utf8'))
  assert.equal(plugin.version, root.version)
  assert.equal(root.engines.dsh, '>=0.3.0-alpha.1 <1.0.0-0')
  assert.equal(plugin.engines.dsh, root.engines.dsh)
  assert.deepEqual(root.files.filter(file => file.startsWith('plugin')), plugin.files.map(file => `plugin/${file}`))
})

test('detectRuntime rejects .NET Framework 4.8 and does not mistake .NET 10 for Framework', async () => {
  const { detectRuntime } = await load()
  for (const output of ['    Release    REG_DWORD    0x80ea8\r\n', 'Microsoft.WindowsDesktop.App 10.0.15 [C:\\Program Files\\dotnet]']) {
    assert.deepEqual(await detectRuntime(async () => output), { installed: false })
  }
})

test('detectRuntime reports registry query errors without configuring the helper', async () => {
  const { detectRuntime, RUNTIME_URL } = await load()
  await assert.rejects(() => detectRuntime(async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) }), new RegExp(RUNTIME_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  await assert.rejects(() => detectRuntime(async () => { throw new Error('permission denied') }), /Could not query \.NET Framework: permission denied/)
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

test('clean profile inserts CUA components only after helperPath is available', async () => {
  const { ensureWindowsComponents } = await load()
  const entries = []
  const inserted = []
  const editor = {
    entries: () => entries,
    insert: async row => {
      if (row.id === 'cua-windows' && !row.config?.helperPath) throw new Error('helperPath required before cua-windows activation')
      inserted.push(structuredClone(row))
      entries.push({ options: structuredClone(row) })
    },
  }
  await ensureWindowsComponents(editor, 'C:\\helper\\dsh-cua-windows.exe')
  assert.deepEqual(inserted, [
    { id: 'cua-provider-registry', name: '@deepseek-ai/dsh-computer-use', config: {} },
    { id: 'cua-windows', name: '@deepseek-ai/dsh-cua-windows', config: { agentPreset: 'ptc', helperPath: 'C:\\helper\\dsh-cua-windows.exe' } },
    { id: 'ui-cua', name: '@deepseek-ai/dsh-cua', config: {} },
  ])
})

test('existing CUA rows are reused and only Windows config is updated', async () => {
  const { ensureWindowsComponents } = await load()
  const windows = { options: { id: 'cua-windows', config: { agentPreset: 'ptc', timeoutMs: 123 } } }
  const entries = [
    { options: { id: 'cua-provider-registry', config: {} } }, windows,
    { options: { id: 'ui-cua', config: {} } },
  ]
  let inserted = 0
  let next
  const editor = {
    entries: () => entries,
    insert: async () => { inserted++ },
    editRow: async (entry, change) => { next = change(entry.options.config) },
  }
  await ensureWindowsComponents(editor, 'C:\\helper\\dsh-cua-windows.exe')
  assert.equal(inserted, 0)
  assert.deepEqual(next, { agentPreset: 'ptc', timeoutMs: 123, helperPath: 'C:\\helper\\dsh-cua-windows.exe' })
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

test('verifyManifest rejects a digest mismatch', async () => {
  const { verifyManifest } = await load()
  const root = await makeTempDir(join(tmpdir(), 'cua-helper-test-'))
  await mkdir(join(root, 'nested'))
  await writeFile(join(root, 'nested', 'helper.txt'), 'actual')
  const manifest = makeManifest(Buffer.from('actual'), '00'.repeat(32))
  manifest.executable = 'nested/helper.txt'
  manifest.files = { 'nested/helper.txt': '00'.repeat(32) }
  manifest.sha256 = '00'.repeat(32)
  await assert.rejects(() => verifyManifest(root, manifest), /SHA-256 mismatch/)
  assert.equal(await readFile(join(root, 'nested', 'helper.txt'), 'utf8'), 'actual')
})

test('verifyManifest rejects wrong architecture and unlisted payload files', async () => {
  const { verifyManifest } = await load()
  const root = await makeTempDir(join(tmpdir(), 'cua-helper-manifest-'))
  const bytes = Buffer.from('exe')
  await writeFile(join(root, 'dsh-cua-windows.exe'), bytes)
  const manifest = makeManifest(bytes)
  await assert.rejects(() => verifyManifest(root, { ...manifest, architecture: 'x64' }), /architecture/)
  await writeFile(join(root, 'unlisted.dll'), 'unexpected')
  await assert.rejects(() => verifyManifest(root, manifest), /payload file list mismatch/)
})

test('verifyManifest rejects a payload made for the old Windows handshake', async () => {
  const { verifyManifest } = await load()
  const root = await makeTempDir(join(tmpdir(), 'cua-helper-stale-protocol-'))
  const bytes = Buffer.from('old payload')
  await writeFile(join(root, 'dsh-cua-windows.exe'), bytes)
  await assert.rejects(() => verifyManifest(root, {
    ...makeManifest(bytes), runtime: 'Microsoft.WindowsDesktop.App 10.*', version: '0.2.3-alpha.3',
    source: 'deepseek-ai/deepseek-harness@841f76d3c51966375ebed9b25512ebce4ac02079',
  }), /runtime\/version\/source/)
})

test('RC setup skips a complete alpha helper that rejects --host-pid, even if it is preferred', async () => {
  const { HELPER_RELATIVE_PATH, reuseInstalledHelper } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-rc-upgrade-'))
  const root = join(home, HELPER_RELATIVE_PATH)
  await mkdir(root, { recursive: true })
  const bytes = Buffer.from('alpha executable')
  const preferredPath = join(root, 'dsh-cua-windows.exe')
  const manifest = JSON.stringify({ ...makeManifest(bytes), version: '0.3.0-alpha.1',
    source: 'deepseek-ai/deepseek-harness@741a7ae1a55f760398cf93ae3fd9dbd97cb07e90' })
  await writeFile(preferredPath, bytes)
  await writeFile(join(root, 'cua-helper.json'), manifest)
  const result = await reuseInstalledHelper({ home, preferredPath, manifestSha256: sha256(manifest), ensureOwnership: async () => {} })
  assert.equal(result, undefined)
  assert.deepEqual(await readFile(preferredPath), bytes)
})

test('setup does not overwrite the existing provider when the replacement cannot be verified', async () => {
  const { HELPER_RELATIVE_PATH, setup } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-rollback-config-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  const rows = [{ options: { id: 'cua-windows', config: { helperPath: 'C:\\old\\helper.exe', timeoutMs: 321 } } }]
  const editor = {
    entries: () => rows,
    insert: async () => {},
    editRow: async (entry, change) => { entry.options.config = change(entry.options.config) },
  }
  let downloads = 0
  await mkdir(current, { recursive: true })
  await assert.rejects(() => setup({
    ctx: { configEditor: editor }, home, platform: 'win32', arch: 'arm64', installation: { version: '0.3.0-rc.1' },
    detectRuntimeFn: async () => ({ installed: true, version: '4.8.1' }),
    fetchImpl: async () => { downloads++; throw new Error('replacement unavailable') },
    ensureOwnershipFn: async () => {},
  }), /replacement unavailable/)
  assert.equal(downloads, 1)
  assert.deepEqual(rows[0].options.config, { helperPath: 'C:\\old\\helper.exe', timeoutMs: 321 })
})

test('installHelper preserves the existing helper when the new archive is invalid', async () => {
  const { HELPER_RELATIVE_PATH, installHelper } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-install-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  await mkdir(current, { recursive: true })
  await writeFile(join(current, 'dsh-cua-windows.exe'), 'old-helper')
  await assert.rejects(() => installHelper({
    zipBytes: Buffer.from('archive'), home,
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), 'bad-helper')
      await writeFile(join(destination, 'cua-helper.json'), JSON.stringify(makeManifest(Buffer.from('bad-helper'), '00'.repeat(32))))
    },
  }), /SHA-256 mismatch/)
  assert.equal(await readFile(join(current, 'dsh-cua-windows.exe'), 'utf8'), 'old-helper')
})

test('installHelper creates a missing helper parent directory', async () => {
  const { HELPER_RELATIVE_PATH, installHelper } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-cold-install-'))
  const payload = Buffer.from('new-helper')
  const manifest = JSON.stringify(makeManifest(payload))
  let ownerTarget
  const executable = await installHelper({
    zipBytes: Buffer.from('archive'), home, manifestSha256: sha256(manifest),
    ensureOwnership: async target => { ownerTarget = target },
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), payload)
      await writeFile(join(destination, 'cua-helper.json'), manifest)
    },
  })
  assert.equal(ownerTarget.endsWith('\\payload'), true)
  assert.equal(ownerTarget.startsWith(join(home, 'cua-helper')), true)
  assert.equal(dirname(dirname(executable)), dirname(join(home, HELPER_RELATIVE_PATH)))
  assert.equal(await readFile(executable, 'utf8'), 'new-helper')
})

test('installHelper reuses a verified installed helper with its runtime log', async () => {
  const { HELPER_RELATIVE_PATH, installHelper } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-reuse-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  const executableBytes = Buffer.from('same-helper')
  const executableDigest = require('node:crypto').createHash('sha256').update(executableBytes).digest('hex')
  const manifest = makeManifest(executableBytes, executableDigest)
  await mkdir(current, { recursive: true })
  await writeFile(join(current, 'dsh-cua-windows.exe'), executableBytes)
  await writeFile(join(current, 'cua-helper.json'), JSON.stringify(manifest))
  await writeFile(join(current, 'dsh-cua-windows.log'), 'runtime log')
  let ownerTarget
  let renameCalls = 0
  const result = await installHelper({
    zipBytes: Buffer.from('archive'), home, manifestSha256: sha256(JSON.stringify(manifest)),
    ensureOwnership: async target => { ownerTarget = target },
    renameImpl: async () => { renameCalls++; throw new Error('verified install should not be replaced') },
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), executableBytes)
      await writeFile(join(destination, 'cua-helper.json'), JSON.stringify(manifest))
    },
  })
  assert.equal(result, join(current, 'dsh-cua-windows.exe'))
  assert.equal(ownerTarget, current)
  assert.equal(renameCalls, 0)
  assert.equal(await readFile(join(current, 'dsh-cua-windows.log'), 'utf8'), 'runtime log')
})

test('installHelper publishes beside a locked helper and reuses the new directory offline', async () => {
  const { HELPER_RELATIVE_PATH, installHelper, reuseInstalledHelper } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-locked-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  await mkdir(current, { recursive: true })
  await writeFile(join(current, 'dsh-cua-windows.exe'), 'old-helper')
  const bytes = Buffer.from('new-helper')
  const manifest = JSON.stringify(makeManifest(bytes))
  const ensureOwnership = async () => {}
  const executable = await installHelper({
    zipBytes: Buffer.from('archive'), home, ensureOwnership, manifestSha256: sha256(manifest),
    renameImpl: async (from, to) => {
      if (from === current || to === current) throw Object.assign(new Error('directory locked by Windows'), { code: 'EPERM' })
      return rename(from, to)
    },
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), bytes)
      await writeFile(join(destination, 'cua-helper.json'), manifest)
    },
  })
  assert.notEqual(dirname(executable), current)
  assert.equal(dirname(dirname(executable)), dirname(current))
  assert.equal(await readFile(executable, 'utf8'), 'new-helper')
  assert.equal(await readFile(join(current, 'dsh-cua-windows.exe'), 'utf8'), 'old-helper')
  const reused = await reuseInstalledHelper({ home, ensureOwnership, manifestSha256: sha256(manifest) })
  assert.equal(reused, executable)
})

test('installHelper preserves the old helper when publishing the new directory fails', async () => {
  const { HELPER_RELATIVE_PATH, installHelper } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-rollback-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  await mkdir(current, { recursive: true })
  await writeFile(join(current, 'dsh-cua-windows.exe'), 'old-helper')
  const newBytes = Buffer.from('new-helper')
  const renameImpl = async () => {
    throw Object.assign(new Error('simulated publication failure'), { code: 'EIO' })
  }
  await assert.rejects(() => installHelper({
    zipBytes: Buffer.from('archive'), home, renameImpl, ensureOwnership: async () => {},
    manifestSha256: sha256(JSON.stringify(makeManifest(newBytes))),
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), newBytes)
      await writeFile(join(destination, 'cua-helper.json'), JSON.stringify(makeManifest(newBytes)))
    },
  }), /simulated publication failure/)
  assert.equal(await readFile(join(current, 'dsh-cua-windows.exe'), 'utf8'), 'old-helper')
})

test('ensureCurrentUserOwnership targets only the staged helper root', async () => {
  const { ensureCurrentUserOwnership } = await load()
  const calls = []
  let verifiedPath
  await ensureCurrentUserOwnership('C:\\Users\\ubs\\.dsh\\cua-helper\\.stage-x\\payload', {
    getCurrentUser: async () => 'NanaBubu\\ubs',
    run: async (command, args) => calls.push([command, args]),
    verifyOwner: async target => { verifiedPath = target; return 'NanaBubu\\ubs' },
  })
  assert.deepEqual(calls, [['icacls.exe', ['C:\\Users\\ubs\\.dsh\\cua-helper\\.stage-x\\payload', '/setowner', 'NanaBubu\\ubs', '/T', '/C']]])
  assert.equal(verifiedPath, 'C:\\Users\\ubs\\.dsh\\cua-helper\\.stage-x\\payload')
})

test('reuseInstalledHelper does not hide owner repair failure as a missing helper', async () => {
  const { HELPER_RELATIVE_PATH, setup } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-owner-failure-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  const bytes = Buffer.from('valid-helper')
  const manifest = JSON.stringify(makeManifest(bytes))
  await mkdir(current, { recursive: true })
  await writeFile(join(current, 'dsh-cua-windows.exe'), bytes)
  await writeFile(join(current, 'cua-helper.json'), manifest)
  let downloads = 0
  const editor = { entries: () => [], insert: async () => {} }
  await assert.rejects(() => setup({
    ctx: { configEditor: editor }, platform: 'win32', arch: 'arm64', home, installation: { version: '0.3.0-rc.1' },
    manifestSha256: sha256(manifest),
    detectRuntimeFn: async () => ({ installed: true, version: '4.8.1' }),
    ensureOwnershipFn: async () => { throw new Error('owner repair denied') },
    fetchImpl: async () => { downloads++; throw new Error('download should not run') },
  }), /owner repair denied/)
  assert.equal(downloads, 0)
})

test('setup stops before download or config when .NET Framework is missing', async () => {
  const { setup, RUNTIME_URL } = await load()
  let downloads = 0
  await assert.rejects(() => setup({
    platform: 'win32', arch: 'arm64', detectRuntimeFn: async () => ({ installed: false }),
    fetchImpl: async () => { downloads++; throw new Error('must not download') },
  }), new RegExp(RUNTIME_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.equal(downloads, 0)
})

test('setup reuses a valid local helper offline when helperPath is a Loader expression', async () => {
  const { HELPER_RELATIVE_PATH, setup } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-offline-'))
  const current = join(home, HELPER_RELATIVE_PATH)
  const executableBytes = Buffer.from('installed-helper')
  const manifest = JSON.stringify(makeManifest(executableBytes))
  await mkdir(current, { recursive: true })
  await writeFile(join(current, 'dsh-cua-windows.exe'), executableBytes)
  await writeFile(join(current, 'cua-helper.json'), manifest)
  await writeFile(join(current, 'dsh-cua-windows.log'), 'runtime log')
  const windows = { options: { id: 'cua-windows', config: { helperPath: { __jsExpr: 'dshHomePath("old-helper.exe")' } } } }
  const entries = [windows]
  const editor = {
    entries: () => entries,
    insert: async row => { entries.push({ options: structuredClone(row) }) },
    editRow: async (entry, change) => { entry.options.config = change(entry.options.config) },
  }
  let downloads = 0
  let ownerTarget
  const result = await setup({
    ctx: { configEditor: editor, get: key => key === 'cuaAccess' ? {
      systemStatus: async () => ({ platform: 'windows', helper: { path: windows.options.config.helperPath } }),
    } : undefined }, platform: 'win32', arch: 'arm64', home, installation: { version: '0.3.0-rc.1' },
    manifestSha256: sha256(manifest),
    detectRuntimeFn: async () => ({ installed: true, version: '4.8.1' }),
    fetchImpl: async () => { downloads++; throw new Error('offline') },
    ensureOwnershipFn: async target => { ownerTarget = target },
  })
  assert.equal(downloads, 0)
  assert.equal(ownerTarget, current)
  assert.equal(result.helperPath, join(current, 'dsh-cua-windows.exe'))
  assert.equal(result.reused, true)
  assert.equal(windows.options.config.helperPath, result.helperPath)
})

test('AbortSignal reaches runtime and helper child operations', async () => {
  const { detectRuntime, ensureCurrentUserOwnership, installHelper } = await load()
  const controller = new AbortController()
  let runtimeSignal
  await detectRuntime(async (_command, _args, options) => {
    runtimeSignal = options.signal
    return '    Release    REG_DWORD    0x82405\r\n'
  }, controller.signal)
  const ownershipSignals = []
  await ensureCurrentUserOwnership('C:\\stage\\payload', {
    signal: controller.signal,
    getCurrentUser: async signal => { ownershipSignals.push(signal); return 'NanaBubu\\ubs' },
    run: async (_command, _args, options) => { ownershipSignals.push(options.signal) },
    verifyOwner: async (_target, signal) => { ownershipSignals.push(signal); return 'NanaBubu\\ubs' },
  })
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-signal-'))
  const bytes = Buffer.from('helper')
  let extractSignal
  let ownerSignal
  await installHelper({
    zipBytes: Buffer.from('archive'), home, signal: controller.signal,
    manifestSha256: sha256(JSON.stringify(makeManifest(bytes))),
    extractArchive: async (_zip, destination, signal) => {
      extractSignal = signal
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), bytes)
      await writeFile(join(destination, 'cua-helper.json'), JSON.stringify(makeManifest(bytes)))
    },
    ensureOwnership: async (_target, options) => { ownerSignal = options.signal },
  })
  assert.equal(runtimeSignal, controller.signal)
  assert.deepEqual(ownershipSignals, [controller.signal, controller.signal, controller.signal])
  assert.equal(extractSignal, controller.signal)
  assert.equal(ownerSignal, controller.signal)
})

test('fetchRelease supplies a bounded abort signal', async () => {
  const { fetchRelease } = await load()
  let options
  await fetchRelease(async (_url, supplied) => { options = supplied; return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) } }, 'https://example.invalid/helper.zip', 1234)
  assert.equal(options.signal instanceof AbortSignal, true)
  assert.equal(options.signal.aborted, false)
})

test('fetchRelease reports a response-body timeout and preserves caller cancellation', async () => {
  const { fetchRelease } = await load()
  const onBody = async (_url, { signal }) => ({
    ok: true, arrayBuffer: () => delay(1000, undefined, { signal }),
  })
  await assert.rejects(() => fetchRelease(onBody, 'https://example.invalid/helper.zip', 5), /download timed out/i)
  const controller = new AbortController()
  const cancelled = new Error('caller cancelled')
  controller.abort(cancelled)
  await assert.rejects(() => fetchRelease(onBody, 'https://example.invalid/helper.zip', 1000, controller.signal), error => error === cancelled)
})

test('verifyArchiveDigest rejects an unpinned release archive', async () => {
  const { verifyArchiveDigest } = await load()
  assert.equal(verifyArchiveDigest(Buffer.from('payload'), '239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5'), true)
  assert.throws(() => verifyArchiveDigest(Buffer.from('payload'), '00'.repeat(32)), /release archive SHA-256 mismatch/)
})

test('an internally consistent replacement with a different manifest digest is rejected before publishing', async () => {
  const { installHelper } = await load()
  const home = await makeTempDir(join(tmpdir(), 'cua-helper-unpinned-'))
  const bytes = Buffer.from('unapproved executable')
  await assert.rejects(installHelper({
    home, zipBytes: Buffer.from('fixture'),
    extractArchive: async (_zip, destination) => {
      await mkdir(destination, { recursive: true })
      await writeFile(join(destination, 'dsh-cua-windows.exe'), bytes)
      await writeFile(join(destination, 'cua-helper.json'), JSON.stringify(makeManifest(bytes)))
    },
    ensureOwnership: async () => { throw new Error('unexpected ownership change') },
  }), /manifest SHA-256 mismatch/)
})

test('RC installer rejects the previous known alpha archive and manifest pins', async () => {
  const { RELEASE_SHA256, RELEASE_MANIFEST_SHA256 } = await load()
  assert.match(RELEASE_SHA256, /^[a-f0-9]{64}$/)
  assert.match(RELEASE_MANIFEST_SHA256, /^[a-f0-9]{64}$/)
  assert.notEqual(RELEASE_SHA256, 'a4da17bfab2f252b2d3f185c215b38f121b5a4cef1bb801f795611cd11620d98')
  assert.notEqual(RELEASE_MANIFEST_SHA256, 'fda642aab7426af23add4c8db990a0402c7f38be87d36b71b8372182560fc6a9')
})

test('release URL pins an immutable build tag', async () => {
  const { RELEASE_ZIP_URL } = await load()
  assert.match(RELEASE_ZIP_URL, /releases\/download\/cua-helper-v0\.3\.0-rc\.1\//)
})
