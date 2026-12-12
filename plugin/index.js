import { execFile as execFileCallback } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { recordSetupResult, registerAutomaticSetup } from './automatic.js'

const execFile = promisify(execFileCallback)

export const RUNTIME_URL = 'https://dotnet.microsoft.com/download/dotnet-framework/net481'
export const RUNTIME_NAME = 'Microsoft .NET Framework 4.8.1'
export const HELPER_RELATIVE_PATH = join('cua-helper', 'win-arm64-framework')
const executableName = 'dsh-cua-windows.exe'
const providerName = '@deepseek-ai/dsh-cua-windows'
function pin(version, revision, sha256, manifestSha256) {
  return Object.freeze({ version, source: `deepseek-ai/deepseek-harness@${revision}`, sha256, manifestSha256,
    url: `https://github.com/deepmean/dsh-cua-helper-arm64/releases/download/cua-helper-v${version}/cua-helper-win-arm64-framework.zip`,
    prefix: `${basename(HELPER_RELATIVE_PATH)}-${sha256.slice(0, 12)}-` })
}
const currentRelease = pin('0.3.0-rc.1', 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87',
  'e9d40ab2647aa307744b3d849bceec47f4be582b93a84c564cbea276ec803fae',
  '39949c6820125deb98f39e01cff7383e9c7f8f40347d56df842f36c223e677c6')
const releases = [currentRelease, pin('0.3.0-alpha.1', '741a7ae1a55f760398cf93ae3fd9dbd97cb07e90',
  'a4da17bfab2f252b2d3f185c215b38f121b5a4cef1bb801f795611cd11620d98',
  'fda642aab7426af23add4c8db990a0402c7f38be87d36b71b8372182560fc6a9')]
export const { url: RELEASE_ZIP_URL, sha256: RELEASE_SHA256, manifestSha256: RELEASE_MANIFEST_SHA256,
  version: RELEASE_VERSION, source: RELEASE_SOURCE } = currentRelease

// Resolve from the launcher's installation. A linked plugin may be in a different checkout.
async function resolveInstallation(ctx) {
  const profile = ctx?.get?.('profileContext')
  const anchor = profile?.installAnchor ?? (process.env.DSH_INSTALL_DIR && join(process.env.DSH_INSTALL_DIR, 'package.json'))
  if (!anchor || !isAbsolute(anchor)) throw new Error('DSH installation anchor unavailable; cannot determine CUA version')
  const host = JSON.parse(await readFile(anchor, 'utf8'))
  const providerFile = createRequire(anchor).resolve(`${providerName}/package.json`)
  const provider = JSON.parse(await readFile(providerFile, 'utf8'))
  if (host.name !== '@deepseek-ai/dsh' || provider.name !== providerName || typeof host.version !== 'string'
      || !host.version || provider.version !== host.version) {
    throw new Error(`DSH version ${host.version} and Windows CUA version ${provider.version} do not match; repair the DSH installation`)
  }
  return { version: host.version, providerDir: dirname(providerFile).replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked') }
}

export const inject = ['configEditor']

export function isSupportedHost(platform = process.platform, arch = process.arch) {
  return platform === 'win32' && arch === 'arm64'
}

export async function detectRuntime(exec = defaultExec, signal) {
  let output
  try {
    output = await exec('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full', '/v', 'Release', '/reg:64'], { signal })
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(`Could not query .NET Framework: ${error instanceof Error ? error.message : String(error)}. Check ${RUNTIME_NAME}: ${RUNTIME_URL}`, { cause: error })
  }
  const release = String(output).match(/^[ \t]*Release[ \t]+REG_DWORD[ \t]+(0x[\da-f]+|\d+)[ \t\r]*$/im)?.[1]
  // net48 targets the v4 API; 4.8.1 is the first .NET Framework runtime native on ARM64.
  return Number(release) >= 533320 ? { installed: true, version: '4.8.1' } : { installed: false }
}

async function defaultExec(command, args, options = {}) {
  const result = await execFile(command, args, { windowsHide: true, ...options })
  return result.stdout
}

export async function verifyManifest(root, manifest, { allowRuntimeLog = false, release = currentRelease } = {}) {
  if (manifest?.schemaVersion !== 1 || manifest.platform !== 'windows' || manifest.architecture !== 'arm64') {
    throw new Error('CUA helper manifest platform/architecture is invalid')
  }
  if (manifest.runtime !== RUNTIME_NAME
    || manifest.version !== release.version || manifest.source !== release.source) {
    throw new Error('CUA helper manifest runtime/version/source is invalid')
  }
  return verifyFiles(root, manifest, allowRuntimeLog)
}

async function verifyFiles(root, manifest, allowRuntimeLog) {
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new Error('CUA helper manifest file list is invalid')
  }
  const executableName = manifest.executable ?? 'dsh-cua-windows.exe'
  if (typeof manifest.files[executableName] !== 'string' || manifest.sha256 !== manifest.files[executableName]) {
    throw new Error('CUA helper manifest executable digest is invalid')
  }
  const expectedFiles = Object.keys(manifest.files).sort()
  const actualFiles = (await listFiles(root)).filter(file => file !== 'cua-helper.json'
    && !(allowRuntimeLog && file === 'dsh-cua-windows.log')).sort()
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error('CUA helper manifest payload file list mismatch')
  }
  const forbiddenRuntimeFiles = new Set(['coreclr.dll', 'hostfxr.dll', 'hostpolicy.dll', 'System.Private.CoreLib.dll', 'clrjit.dll'])
  if (actualFiles.some(file => forbiddenRuntimeFiles.has(file.split('/').at(-1)))) {
    throw new Error('CUA helper payload unexpectedly contains the .NET Runtime')
  }
  for (const [relative, expected] of Object.entries(manifest.files)) {
    if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected)) throw new Error(`Invalid SHA-256 value for ${relative}`)
    if (relative.includes('..') || relative.startsWith('/') || /[\\:]/.test(relative)) throw new Error(`Invalid helper manifest path: ${relative}`)
    const bytes = await readFile(join(root, relative))
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== expected.toLowerCase()) throw new Error(`SHA-256 mismatch for ${relative}`)
  }
  const executable = join(root, executableName)
  return executable
}

async function bundledHelper({ providerDir, version }, signal) {
  if (!providerDir) return
  for (const architecture of ['arm64', 'x64']) {
    signal?.throwIfAborted()
    const root = join(providerDir, 'native', 'bin', `win-${architecture}`)
    let raw
    try { raw = await readFile(join(root, 'cua-helper.json'), { signal }) }
    catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    const manifest = JSON.parse(raw.toString('utf8'))
    if (manifest.schemaVersion !== 1 || manifest.platform !== 'windows' || manifest.architecture !== architecture
        || manifest.version !== version || manifest.executable !== executableName) {
      throw new Error(`Bundled CUA version or architecture mismatch for DSH ${version} (${architecture})`)
    }
    const helperPath = await verifyFiles(root, manifest, true)
    const bytes = await readFile(helperPath, { signal })
    const offset = bytes.length >= 64 ? bytes.readUInt32LE(60) : 0
    if (offset < 64 || offset + 6 > bytes.length || bytes.readUInt16LE(0) !== 0x5a4d
        || bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 4) !== (architecture === 'arm64' ? 0xaa64 : 0x8664)) {
      throw new Error(`Bundled CUA executable architecture is not ${architecture}`)
    }
    return { helperPath, architecture, source: 'bundled', reused: true }
  }
}

async function listFiles(directory, relative = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const name = relative ? `${relative}/${entry.name}` : entry.name
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await listFiles(absolute, name))
    else if (entry.isFile()) files.push(name.replaceAll('\\', '/'))
    else throw new Error(`Unsupported helper payload entry: ${name}`)
  }
  return files
}

export function verifyArchiveDigest(bytes, expected = RELEASE_SHA256) {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected.toLowerCase()) throw new Error(`CUA helper release archive SHA-256 mismatch: ${actual}`)
  return true
}

export async function ensureCurrentUserOwnership(directory, {
  getCurrentUser = async signal => defaultExec('whoami.exe', [], { signal }),
  run = defaultExec,
  verifyOwner = async (target, signal) => {
    const literal = `'${target.replaceAll("'", "''")}'`
    return defaultExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Acl -LiteralPath ${literal}).Owner`], { signal })
  },
  signal,
} = {}) {
  signal?.throwIfAborted()
  const owner = String(await getCurrentUser(signal)).trim()
  if (!owner) throw new Error('Could not resolve the current Windows user for helper ownership')
  await run('icacls.exe', [directory, '/setowner', owner, '/T', '/C'], { signal })
  const actualOwner = String(await verifyOwner(directory, signal)).trim()
  if (actualOwner.toLowerCase() !== owner.toLowerCase()) {
    throw new Error(`Helper ownership verification failed: expected ${owner}, found ${actualOwner || 'unknown'}`)
  }
  return owner
}

export async function fetchRelease(fetchImpl = fetch, url = RELEASE_ZIP_URL, timeoutMs = 60_000, signal) {
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(timeoutMs)
  const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await fetchImpl(url, { signal: downloadSignal })
    if (!response.ok) throw new Error(`Could not download CUA helper (${response.status}) from ${url}`)
    const bytes = await response.arrayBuffer()
    downloadSignal.throwIfAborted()
    return Buffer.from(bytes)
  } catch (error) {
    if (downloadSignal.aborted && timeout.aborted && downloadSignal.reason === timeout.reason) {
      throw new Error(`CUA helper download timed out after ${timeoutMs / 1000}s. Check access to GitHub Releases: ${url}`, { cause: error })
    }
    signal?.throwIfAborted()
    throw error
  }
}

export async function installHelper({ zipBytes, home, extractArchive = extractZip, ensureOwnership = ensureCurrentUserOwnership,
  renameImpl = rename, signal, release = currentRelease, manifestSha256 = release.manifestSha256 }) {
  signal?.throwIfAborted()
  const helperRoot = dirname(join(home, HELPER_RELATIVE_PATH))
  await mkdir(helperRoot, { recursive: true })
  const stage = await mkdtemp(join(helperRoot, '.stage-'))
  const zipPath = join(stage, 'helper.zip')
  const payload = join(stage, 'payload')
  try {
    await writeFile(zipPath, zipBytes)
    await extractArchive(zipPath, payload, signal)
    const manifestBytes = await readFile(join(payload, 'cua-helper.json'))
    const manifest = JSON.parse(manifestBytes.toString('utf8'))
    await verifyManifest(payload, manifest, { release })
    const digest = createHash('sha256').update(manifestBytes).digest('hex')
    if (digest !== manifestSha256) throw new Error('CUA helper manifest SHA-256 mismatch')
    const existing = await reuseInstalledHelper({
      home, ensureOwnership, signal, release, manifestSha256,
    })
    if (existing) return existing
    await ensureOwnership(payload, { signal })
    signal?.throwIfAborted()
    // Windows can lock every ancestor of a running helper. Publish the staged
    // files into a fresh sibling and let the provider switch via helperPath.
    const destination = join(helperRoot, `${release.prefix}${randomUUID()}`)
    await renameImpl(payload, destination)
    return join(destination, manifest.executable ?? 'dsh-cua-windows.exe')
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

async function extractZip(zipPath, destination, signal) {
  const quote = value => `'${value.replaceAll("'", "''")}'`
  await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `New-Item -ItemType Directory -Force -Path ${quote(destination)} | Out-Null; Expand-Archive -LiteralPath ${quote(zipPath)} -DestinationPath ${quote(destination)} -Force`],
  { windowsHide: true, signal })
}

function providerDisabled(entry) {
  return entry?.disabled === true || entry?.options?.disabled === true
}

export async function configureWindowsProvider(editor, entry, helperPath, signal, before = entry?.options?.config ?? {}) {
  if (!editor || !entry) throw new Error('The cua-windows configuration entry is unavailable')
  signal?.throwIfAborted()
  const expected = structuredClone(before.helperPath)
  if (providerDisabled(entry) || !isDeepStrictEqual(entry.options?.config?.helperPath, expected)) {
    throw new Error('Windows provider changed during setup')
  }
  if (entry.options?.config?.helperPath === helperPath) return
  const edit = editor.editRow ?? editor.edit
  if (typeof edit !== 'function') throw new Error('The DSH configuration editor is unavailable')
  await edit.call(editor, entry, current => {
    // editRow synchronizes profile changes before it invokes this callback.
    signal?.throwIfAborted()
    if (providerDisabled(entry) || !isDeepStrictEqual(current.helperPath, expected)) {
      throw new Error('Windows provider changed during setup')
    }
    return { ...current, helperPath }
  })
}

export function findWindowsProviderEntry(entries) {
  return entries.find(candidate => {
    const candidateId = candidate?.options?.id
    return candidateId === 'cua-windows' || candidateId === 'include:cua-windows'
  })
}

function findEntry(entries, id) {
  return entries.find(candidate => candidate?.options?.id === id || candidate?.options?.id === `include:${id}`)
}

export async function ensureWindowsComponents(editor, helperPath, signal, inserted = [], previous) {
  if (!editor?.entries || typeof editor.insert !== 'function') {
    throw new Error('The DSH configuration editor cannot install Windows Computer Use components')
  }
  const ensure = async (id, name, config) => {
    signal?.throwIfAborted()
    const existing = findEntry(editor.entries(), id)
    if (existing) return existing
    const row = { id, name, config }
    await editor.insert(row)
    inserted.push(row)
    return findEntry(editor.entries(), id)
  }
  await ensure('cua-provider-registry', '@deepseek-ai/dsh-computer-use', {})
  signal?.throwIfAborted()
  const windows = findEntry(editor.entries(), 'cua-windows')
  if (previous && previous.entry !== windows) throw new Error('Windows provider changed during setup')
  if (windows) await configureWindowsProvider(editor, windows, helperPath, signal, previous?.config)
  else await ensure('cua-windows', providerName, { agentPreset: 'ptc', helperPath })
  await ensure('ui-cua', '@deepseek-ai/dsh-cua', {})
}

export async function reuseInstalledHelper({
  home, ensureOwnership = ensureCurrentUserOwnership, release = currentRelease, manifestSha256 = release.manifestSha256, preferredPath, signal,
}) {
  signal?.throwIfAborted()
  const legacyPath = join(home, HELPER_RELATIVE_PATH)
  const helperRoot = dirname(legacyPath)
  const entries = await readdir(helperRoot, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const directories = entries.filter(entry => entry.isDirectory() && (entry.name === basename(legacyPath)
    || entry.name.startsWith(release.prefix))).map(entry => join(helperRoot, entry.name)).sort()
  const preferred = typeof preferredPath === 'string' ? dirname(preferredPath) : legacyPath
  if (directories.includes(preferred)) directories.unshift(...directories.splice(directories.indexOf(preferred), 1))
  for (const directory of directories) {
    signal?.throwIfAborted()
    let executable
    try {
      const bytes = await readFile(join(directory, 'cua-helper.json'), { signal })
      if (createHash('sha256').update(bytes).digest('hex') !== manifestSha256) continue
      executable = await verifyManifest(directory, JSON.parse(bytes.toString('utf8')), { allowRuntimeLog: true, release })
    } catch {
      signal?.throwIfAborted()
      continue
    }
    signal?.throwIfAborted()
    await ensureOwnership(directory, { signal })
    signal?.throwIfAborted()
    return executable
  }
}

export async function waitForWindowsProvider(readEntries, { attempts = 12, delayMs = 1000, delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const entry = findWindowsProviderEntry(readEntries())
    if (entry) return entry
    if (attempt + 1 < attempts) await delay(delayMs)
  }
  throw new Error('The cua-windows configuration entry did not appear after profile composition')
}

async function selectHelper({ installation, home, ensureOwnership, preferredPath, fetchImpl, signal, manifestSha256 }) {
  const release = releases.find(item => item.version === installation.version)
  if (!release) {
    const local = await bundledHelper(installation, signal)
    if (local) return local
    throw new Error(`No matching Windows helper for DSH ${installation.version}. Update the ARM64 setup plugin or repair the Windows provider.`)
  }
  const installed = await reuseInstalledHelper({ home, ensureOwnership, manifestSha256, preferredPath, release, signal })
  if (installed) return { helperPath: installed, reused: true, source: 'release', architecture: 'arm64' }
  let zipBytes
  try { zipBytes = await fetchRelease(fetchImpl, release.url, 60_000, signal) }
  catch (error) {
    signal?.throwIfAborted()
    const bundled = await bundledHelper(installation, signal)
    if (bundled) return bundled
    throw error
  }
  // A completed download that fails verification is never a transport fallback.
  verifyArchiveDigest(zipBytes, release.sha256)
  const helperPath = await installHelper({ zipBytes, home, signal, ensureOwnership, release })
  return { helperPath, reused: false, architecture: 'arm64', source: 'release' }
}

async function sameExecutable(actual, expected) {
  if (typeof actual !== 'string' || !isAbsolute(actual)) return false
  if (normalize(actual).toLowerCase() === normalize(expected).toLowerCase()) return true
  try {
    const [left, right] = await Promise.all([realpath(actual), realpath(expected)])
    return left.toLowerCase() === right.toLowerCase()
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function verifyConnection(ctx, helperPath, signal) {
  const access = ctx.get?.('cuaAccess')
  if (typeof access?.systemStatus !== 'function') throw new Error('The Windows cuaAccess service is unavailable')
  const timeout = AbortSignal.timeout(20_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  deadline.throwIfAborted()
  let abort
  try {
    const stop = new Promise((_, reject) => {
      abort = () => reject(deadline.reason)
      deadline.addEventListener('abort', abort, { once: true })
    })
    // Ask the live provider so the actual Host controls launch flags and handshake.
    const status = await Promise.race([access.systemStatus(), stop])
    const actual = status?.helper?.path
    if (status?.platform !== 'windows' || !await sameExecutable(actual, helperPath)) {
      throw new Error(`Windows provider reported a different helper path: expected ${helperPath}, got ${actual ?? 'unknown'}`)
    }
  } finally { deadline.removeEventListener('abort', abort) }
}

async function restoreProvider(editor, before, helperPath, inserted, signal) {
  const failures = []
  const entry = findWindowsProviderEntry(editor.entries())
  if (before && !providerDisabled(entry) && entry?.options.config?.helperPath === helperPath && before.helperPath !== helperPath) {
    const edit = editor.editRow ?? editor.edit
    try {
      await edit.call(editor, entry, current => {
        signal?.throwIfAborted()
        if (providerDisabled(entry) || current.helperPath !== helperPath) return current
        const next = { ...current }
        if (Object.hasOwn(before, 'helperPath')) next.helperPath = before.helperPath
        else delete next.helperPath
        return next
      })
    } catch (error) { failures.push(error) }
  }
  for (const row of inserted.reverse()) {
    signal?.throwIfAborted()
    const created = findEntry(editor.entries(), row.id)
    if (!created) continue
    if (created.options.name !== row.name || !isDeepStrictEqual(created.options.config, row.config)
        || providerDisabled(created)) break
    if (row.id === 'cua-provider-registry' && findWindowsProviderEntry(editor.entries())) break
    try { await editor.remove(created) }
    catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join('; '))
}

export async function setup({
  ctx, platform = process.platform, arch = process.arch, fetchImpl = fetch,
  home = process.env.DSH_HOME || join(homedir(), '.dsh'),
  detectRuntimeFn = signal => detectRuntime(defaultExec, signal),
  ensureOwnershipFn = ensureCurrentUserOwnership, manifestSha256, installation, signal,
} = {}) {
  signal?.throwIfAborted()
  if (!isSupportedHost(platform, arch)) return { skipped: true, reason: 'Windows ARM64 is required' }
  const editor = ctx?.get?.('configEditor') ?? ctx?.configEditor
  const windows = editor?.entries && findWindowsProviderEntry(editor.entries())
  if (providerDisabled(windows)) return { skipped: true, reason: 'Windows provider disabled' }
  const before = windows && structuredClone(windows.options.config ?? {})
  const runtime = await detectRuntimeFn(signal)
  if (!runtime.installed) throw new Error(`Install ${RUNTIME_NAME} on Windows ARM64: ${RUNTIME_URL}`)
  if (!editor?.entries) throw new Error('DSH configEditor is unavailable; helper was not downloaded')
  installation ??= await resolveInstallation(ctx)
  const selected = await selectHelper({ installation, home, preferredPath: before?.helperPath,
    ensureOwnership: ensureOwnershipFn, fetchImpl, signal, manifestSha256 })
  signal?.throwIfAborted()
  const current = findWindowsProviderEntry(editor.entries())
  if (current !== windows || providerDisabled(current) || !isDeepStrictEqual(current?.options.config?.helperPath, before?.helperPath)) {
    throw new Error('Windows provider changed during setup. Retry with current configuration.')
  }
  const inserted = []
  try {
    await ensureWindowsComponents(editor, selected.helperPath, signal, inserted, { entry: windows, config: before })
    await verifyConnection(ctx, selected.helperPath, signal)
    signal?.throwIfAborted()
    const active = findWindowsProviderEntry(editor.entries())
    if (providerDisabled(active) || active?.options.config?.helperPath !== selected.helperPath) {
      throw new Error('Windows provider path changed during setup')
    }
  } catch (error) {
    // A disposed generation must never revert its successor's chosen path.
    signal?.throwIfAborted()
    try { await restoreProvider(editor, before, selected.helperPath, inserted, signal) }
    catch (rollback) {
      throw new AggregateError([error, rollback], `CUA setup failed: ${error.message}. Rollback failed: ${rollback.message}`)
    }
    throw new Error(`DSH ${installation.version} CUA ${selected.source}/${selected.architecture}: ${error.message}`, { cause: error })
  }
  return { skipped: false, runtime: runtime.version, dshVersion: installation.version, ...selected }
}

export async function apply(ctx) {
  registerAutomaticSetup(ctx, async ({ signal }) => {
    const home = ctx.get('profileContext')?.home ?? (process.env.DSH_HOME || join(homedir(), '.dsh'))
    const result = await setup({ ctx, signal, home })
    signal.throwIfAborted()
    if (!result.skipped) await recordSetupResult(home, result)
    return result
  })
}
