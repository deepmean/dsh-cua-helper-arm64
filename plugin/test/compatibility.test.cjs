const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const sha = data => createHash('sha256').update(data).digest('hex')
const exe = 'dsh-cua-windows.exe'
const rc = '0.3.0-rc.1'
const alpha = '0.3.0-alpha.1'
const future = '0.3.1-rc.2'

async function fixture(t, version, providerVersion = version) {
  const home = await mkdtemp(join(tmpdir(), 'cua-compat-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const installAnchor = join(home, 'package.json')
  const providerName = '@deepseek-ai/dsh-cua-windows'
  const provider = join(home, 'node_modules', providerName)
  await mkdir(provider, { recursive: true })
  await writeFile(installAnchor, JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  await writeFile(join(provider, 'package.json'), JSON.stringify({ name: providerName, version: providerVersion }))
  const row = { options: { id: 'cua-windows', name: providerName, config: { helperPath: 'C:\\old.exe', timeoutMs: 777, blockSystemInput: true } } }
  const entries = [row, { options: { id: 'ui-cua' } }, { options: { id: 'cua-provider-registry' } }]
  const editor = {
    entries: () => entries,
    insert: async options => { entries.push({ options }) },
    remove: async entry => { entries.splice(entries.indexOf(entry), 1) },
    editRow: async (entry, change) => { entry.options.config = change(structuredClone(entry.options.config)) },
  }
  const calls = []
  const access = { systemStatus: async () => {
    calls.push(row.options.config.helperPath)
    return { platform: 'windows', sessionLocked: true, helper: { path: row.options.config.helperPath } }
  } }
  const services = { profileContext: { installAnchor, home }, configEditor: editor, cuaAccess: access }
  const options = {
    ctx: { get: key => services[key] }, platform: 'win32', arch: 'arm64', home,
    detectRuntimeFn: async () => ({ installed: true, version: '4.8.1' }),
    ensureOwnershipFn: async () => { throw new Error('unexpected ACL change') },
    fetchImpl: async url => { throw new Error(`unexpected download: ${url}`) },
  }
  async function ship(architecture, v = version) {
    const dir = join(provider, 'native', 'bin', `win-${architecture}`)
    await mkdir(dir, { recursive: true })
    const bytes = Buffer.alloc(256)
    bytes.write('MZ'); bytes.writeUInt32LE(128, 60); bytes.write('PE\0\0', 128)
    bytes.writeUInt16LE(architecture === 'arm64' ? 0xaa64 : 0x8664, 132)
    await writeFile(join(dir, exe), bytes)
    await writeFile(join(dir, 'library.dll'), 'library')
    const manifest = { schemaVersion: 1, platform: 'windows', architecture, version: v, executable: exe,
      sha256: sha(bytes), files: { [exe]: sha(bytes), 'library.dll': sha('library') } }
    await writeFile(join(dir, 'cua-helper.json'), JSON.stringify(manifest))
    return join(dir, exe)
  }
  return { home, provider, row, access, calls, options, ship, entries, services }
}

test('upgrade and rollback request only the pinned asset for the running provider', async t => {
  const { setup } = await import('../index.js')
  for (const version of [rc, alpha]) {
    const { options, row } = await fixture(t, version)
    let requested
    await assert.rejects(setup({ ...options, fetchImpl: async url => { requested = url; throw new Error('offline') } }), /offline/)
    assert.equal(requested, `https://github.com/deepmean/dsh-cua-helper-arm64/releases/download/cua-helper-v${version}/cua-helper-win-arm64-framework.zip`)
    assert.equal(row.options.config.helperPath, 'C:\\old.exe')
  }
})

test('a newer DSH uses its own same-version ARM64 payload offline before x64', async t => {
  const { setup } = await import('../index.js')
  const { options, row, calls, ship } = await fixture(t, future)
  await ship('x64')
  const helperPath = await ship('arm64')
  const result = await setup(options)
  assert.equal(result.architecture, 'arm64')
  assert.equal(result.dshVersion, future)
  assert.equal(result.source, 'bundled')
  assert.deepEqual(calls, [helperPath])
  assert.deepEqual(row.options.config, { helperPath, timeoutMs: 777, blockSystemInput: true })
})

test('a newer DSH with only an x64 helper uses the local verified bundled program', async t => {
  const { setup } = await import('../index.js')
  const { options, ship, row, calls } = await fixture(t, future)
  const helperPath = await ship('x64')
  row.options.config.helperPath = helperPath
  const result = await setup(options)
  assert.equal(result.architecture, 'x64')
  assert.equal(result.helperPath, helperPath)
  assert.deepEqual(calls, [helperPath])
})

test('an offline upgrade can use a matching installed helper, but a bad download hash fails closed', async t => {
  const { setup } = await import('../index.js')
  const { options, ship, row } = await fixture(t, rc)
  const helperPath = await ship('arm64')
  const result = await setup({ ...options, fetchImpl: async () => { throw new Error('offline') } })
  assert.equal(result.helperPath, helperPath)
  assert.equal(result.source, 'bundled')
  row.options.config.helperPath = 'C:\\previous.exe'
  await assert.rejects(setup({ ...options, fetchImpl: async () => new Response('wrong bytes') }), /archive SHA-256/)
  assert.equal(row.options.config.helperPath, 'C:\\previous.exe')
})

test('disabled Windows provider stays disabled and does not trigger downloads or probes', async t => {
  const { setup } = await import('../index.js')
  const { options, row, calls } = await fixture(t, rc)
  row.options.disabled = true
  const result = await setup(options)
  assert.equal(result.skipped, true)
  assert.equal(row.options.config.helperPath, 'C:\\old.exe')
  assert.deepEqual(calls, [])
})

test('no matching bundle, mismatched versions and altered DLLs fail before configuration', async t => {
  const { setup } = await import('../index.js')
  for (const reason of ['missing', 'version', 'provider', 'hash', 'machine']) {
    const { options, row, ship, provider, calls } = await fixture(t, future, reason === 'provider' ? rc : future)
    if (reason !== 'missing') await ship('arm64', reason === 'version' ? alpha : future)
    const root = join(provider, 'native', 'bin', 'win-arm64')
    if (reason === 'hash') await writeFile(join(root, 'library.dll'), 'corruption')
    if (reason === 'machine') {
      const { readFile } = require('node:fs/promises')
      const file = join(root, 'cua-helper.json')
      const m = JSON.parse(await readFile(file, 'utf8'))
      await writeFile(join(root, exe), 'wrong arch')
      m.sha256 = m.files[exe] = sha('wrong arch')
      await writeFile(file, JSON.stringify(m))
    }
    await assert.rejects(setup(options), /matching|version|SHA-256|architecture/i)
    assert.equal(row.options.config.helperPath, 'C:\\old.exe')
    assert.deepEqual(calls, [])
  }
})

test('a failed provider check restores the original path including absent and expression values', async t => {
  const { setup } = await import('../index.js')
  for (const previous of [undefined, 'C:\\old.exe', { __jsExpr: 'original()' }]) {
    const { options, row, ship, access } = await fixture(t, future)
    const helperPath = await ship('x64')
    if (previous === undefined) delete row.options.config.helperPath
    else row.options.config.helperPath = previous
    const before = structuredClone(row.options.config)
    access.systemStatus = async () => {
      assert.equal(row.options.config.helperPath, helperPath)
      row.options.config.timeoutMs = 888
      throw new Error('NATIVE_IO')
    }
    await assert.rejects(setup(options), /NATIVE_IO/)
    assert.deepEqual(row.options.config, { ...before, timeoutMs: 888 })
  }
})

test('wrong process path is not a successful switch and concurrent user edits survive rollback', async t => {
  const { setup } = await import('../index.js')
  const { options, row, ship, access } = await fixture(t, future)
  await ship('x64')
  access.systemStatus = async () => {
    row.options.config.helperPath = 'C:\\user-choice.exe'
    return { platform: 'windows', helper: { path: 'C:\\other.exe' } }
  }
  await assert.rejects(setup(options), /path/i)
  assert.equal(row.options.config.helperPath, 'C:\\user-choice.exe')
})

test('first install removes newly inserted rows when the real provider is unavailable', async t => {
  const { setup } = await import('../index.js')
  const { options, ship, entries, services } = await fixture(t, future)
  entries.length = 0
  delete services.cuaAccess
  await ship('arm64')
  await assert.rejects(setup(options), /cuaAccess/)
  assert.deepEqual(entries, [])
})

test('the effective disabled flag includes parent groups and expressions', async t => {
  const { setup } = await import('../index.js')
  const { options, row, calls } = await fixture(t, future)
  row.disabled = true
  row.options.disabled = { __jsExpr: 'true' }
  assert.equal((await setup(options)).skipped, true)
  assert.deepEqual(calls, [])
})

test('the write callback preserves changes synchronized after the editor lock was requested', async t => {
  const { setup } = await import('../index.js')
  const { options, row, ship, services, calls } = await fixture(t, future)
  await ship('arm64')
  services.configEditor.editRow = async (entry, change) => {
    entry.options.config.helperPath = 'C:\\user-choice.exe'
    entry.options.config = change(entry.options.config)
  }
  await assert.rejects(setup(options), /changed during setup/i)
  assert.equal(row.options.config.helperPath, 'C:\\user-choice.exe')
  assert.deepEqual(calls, [])
})

test('an editor operation queued before cancellation cannot change the provider later', async t => {
  const { setup } = await import('../index.js')
  const { options, row, ship, services } = await fixture(t, future)
  await ship('arm64')
  const controller = new AbortController()
  const writes = []
  services.configEditor.editRow = async (entry, change) => {
    controller.abort()
    entry.options.config = change(entry.options.config)
    writes.push(entry.options.config.helperPath)
  }
  await assert.rejects(setup({ ...options, signal: controller.signal }), /abort/i)
  assert.deepEqual(writes, [])
  assert.equal(row.options.config.helperPath, 'C:\\old.exe')
})

test('a rejected path restoration still removes the separately added UI row', async t => {
  const { setup } = await import('../index.js')
  const { options, row, ship, services, entries, access } = await fixture(t, future)
  await ship('arm64')
  delete row.options.config.helperPath
  entries.splice(1, 1)
  services.configEditor.editRow = async (entry, change) => {
    const next = change(entry.options.config)
    if (!next.helperPath) throw new Error('default ARM64 missing')
    entry.options.config = next
  }
  access.systemStatus = async () => { throw new Error('NATIVE_IO') }
  await assert.rejects(setup(options), /NATIVE_IO.*default ARM64 missing/)
  assert.deepEqual(entries.map(item => item.options.id), ['cua-windows', 'cua-provider-registry'])
})

test('the same executable via a junction and its real path passes the live check', async t => {
  const { setup } = await import('../index.js')
  const { home, options, ship, access } = await fixture(t, future)
  const { symlink } = require('node:fs/promises')
  const { dirname } = require('node:path')
  const path = await ship('arm64')
  const alias = join(home, 'alias')
  await symlink(dirname(path), alias, 'junction')
  access.systemStatus = async () => ({ platform: 'windows', helper: { path: join(alias, exe) } })
  assert.equal((await setup(options)).helperPath, path)
})
