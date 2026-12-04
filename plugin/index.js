import { execFile as execFileCallback } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { recordSetupResult, registerAutomaticSetup } from './automatic.js'

const execFile = promisify(execFileCallback)

export const RUNTIME_URL = 'https://dotnet.microsoft.com/en-us/download/dotnet/10.0/thank-you/runtime-desktop-10.0.15-windows-arm64-installer'
export const RELEASE_ZIP_URL = 'https://github.com/deepmean/dsh-cua-helper-arm64/releases/download/cua-helper-build-46812970377-1/cua-helper-win-arm64-framework.zip'
export const RELEASE_SHA256 = '43fbbf2c8c2e77c9871640d30307d1221449f1f41a6ff7f2503a0ff8697e217f'
export const RELEASE_MANIFEST_SHA256 = '82046f5f2ed4a08a05a536b19178ec0b5cdb5a744d46f4d3216786c7a22642b6'
export const RUNTIME_NAME = 'Microsoft.WindowsDesktop.App'
export const RELEASE_VERSION = '0.2.3-alpha.3'
export const RELEASE_SOURCE = 'deepseek-ai/deepseek-harness@841f76d3c51966375ebed9b25512ebce4ac02079'
export const HELPER_RELATIVE_PATH = join('cua-helper', 'win-arm64-framework')
const releaseDirectoryPrefix = `${basename(HELPER_RELATIVE_PATH)}-${RELEASE_SHA256.slice(0, 12)}-`

export const inject = ['configEditor']

export function isSupportedHost(platform = process.platform, arch = process.arch) {
  return platform === 'win32' && arch === 'arm64'
}

export async function detectRuntime(exec = defaultExec, signal) {
  let output
  try {
    output = await exec('dotnet', ['--list-runtimes'], { signal })
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`.NET Desktop Runtime was not found. Install it from: ${RUNTIME_URL}`, { cause: error })
    throw new Error(`Could not query .NET runtimes: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  const versions = [...String(output).matchAll(/Microsoft\.WindowsDesktop\.App\s+(10\.\d+(?:\.\d+)?)/g)].map(match => match[1])
  return versions.length === 0 ? { installed: false } : { installed: true, version: versions.sort(compareVersions).at(-1) }
}

function compareVersions(left, right) {
  return left.split('.').map(Number).map((value, index) => value - Number(right.split('.')[index] ?? 0)).find(value => value !== 0) ?? 0
}

async function defaultExec(command, args, options = {}) {
  const result = await execFile(command, args, { windowsHide: true, ...options })
  return result.stdout
}

export async function verifyManifest(root, manifest, { allowRuntimeLog = false } = {}) {
  if (manifest?.schemaVersion !== 1 || manifest.platform !== 'windows' || manifest.architecture !== 'arm64') {
    throw new Error('CUA helper manifest platform/architecture is invalid')
  }
  if (manifest.runtime !== 'Microsoft.WindowsDesktop.App 10.*'
    || manifest.version !== RELEASE_VERSION || manifest.source !== RELEASE_SOURCE) {
    throw new Error('CUA helper manifest runtime/version/source is invalid')
  }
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
    if (relative.includes('..') || relative.startsWith('/') || relative.includes('\\')) throw new Error(`Invalid helper manifest path: ${relative}`)
    const bytes = await readFile(join(root, relative))
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== expected.toLowerCase()) throw new Error(`SHA-256 mismatch for ${relative}`)
  }
  const executable = join(root, executableName)
  return executable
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

export async function installHelper({ zipBytes, home, extractArchive = extractZip, ensureOwnership = ensureCurrentUserOwnership, renameImpl = rename, signal }) {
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
    await verifyManifest(payload, manifest)
    const existing = await reuseInstalledHelper({
      home, ensureOwnership, signal, manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    })
    if (existing) return existing
    await ensureOwnership(payload, { signal })
    signal?.throwIfAborted()
    // Windows can lock every ancestor of a running helper. Publish the staged
    // files into a fresh sibling and let the provider switch via helperPath.
    const destination = join(helperRoot, `${releaseDirectoryPrefix}${randomUUID()}`)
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

export async function configureWindowsProvider(editor, entry, helperPath) {
  if (!editor || !entry) throw new Error('The cua-windows configuration entry is unavailable')
  if (entry.options?.config?.helperPath === helperPath) return
  const edit = editor.editRow ?? editor.edit
  if (typeof edit !== 'function') throw new Error('The DSH configuration editor is unavailable')
  await edit.call(editor, entry, current => ({ ...current, helperPath }))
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

export async function ensureWindowsComponents(editor, helperPath, signal) {
  if (!editor?.entries || typeof editor.insert !== 'function') {
    throw new Error('The DSH configuration editor cannot install Windows Computer Use components')
  }
  const ensure = async (id, name, config) => {
    signal?.throwIfAborted()
    const existing = findEntry(editor.entries(), id)
    if (existing) return existing
    await editor.insert({ id, name, config })
    return findEntry(editor.entries(), id)
  }
  await ensure('cua-provider-registry', '@deepseek-ai/dsh-computer-use', {})
  signal?.throwIfAborted()
  const windows = findEntry(editor.entries(), 'cua-windows')
  if (windows) await configureWindowsProvider(editor, windows, helperPath)
  else await editor.insert({
    id: 'cua-windows', name: '@deepseek-ai/dsh-cua-windows',
    config: { agentPreset: 'ptc', helperPath },
  })
  await ensure('ui-cua', '@deepseek-ai/dsh-cua', {})
}

export async function reuseInstalledHelper({
  home, ensureOwnership = ensureCurrentUserOwnership, manifestSha256 = RELEASE_MANIFEST_SHA256, preferredPath, signal,
}) {
  signal?.throwIfAborted()
  const legacyPath = join(home, HELPER_RELATIVE_PATH)
  const helperRoot = dirname(legacyPath)
  const entries = await readdir(helperRoot, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const directories = entries.filter(entry => entry.isDirectory() && (entry.name === basename(legacyPath)
    || entry.name.startsWith(releaseDirectoryPrefix))).map(entry => join(helperRoot, entry.name)).sort()
  const preferred = typeof preferredPath === 'string' ? dirname(preferredPath) : legacyPath
  if (directories.includes(preferred)) directories.unshift(...directories.splice(directories.indexOf(preferred), 1))
  for (const directory of directories) {
    signal?.throwIfAborted()
    let executable
    try {
      const bytes = await readFile(join(directory, 'cua-helper.json'), { signal })
      if (createHash('sha256').update(bytes).digest('hex') !== manifestSha256) continue
      executable = await verifyManifest(directory, JSON.parse(bytes.toString('utf8')), { allowRuntimeLog: true })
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

export async function setup({
  ctx, platform = process.platform, arch = process.arch, fetchImpl = fetch,
  home = process.env.DSH_HOME || join(homedir(), '.dsh'),
  detectRuntimeFn = signal => detectRuntime(defaultExec, signal),
  ensureOwnershipFn = ensureCurrentUserOwnership, manifestSha256 = RELEASE_MANIFEST_SHA256, signal,
} = {}) {
  signal?.throwIfAborted()
  if (!isSupportedHost(platform, arch)) return { skipped: true, reason: 'Windows ARM64 is required' }
  const runtime = await detectRuntimeFn(signal)
  if (!runtime.installed) throw new Error(`Install .NET 10 Windows Desktop Runtime (ARM64): ${RUNTIME_URL}`)
  const editor = ctx?.get?.('configEditor') ?? ctx?.configEditor
  if (!editor?.entries) throw new Error('DSH configEditor is unavailable; helper was not downloaded')
  const preferredPath = findWindowsProviderEntry(editor.entries())?.options?.config?.helperPath
  const installed = await reuseInstalledHelper({ home, ensureOwnership: ensureOwnershipFn, manifestSha256, preferredPath, signal })
  if (installed) {
    await ensureWindowsComponents(editor, installed, signal)
    return { skipped: false, reused: true, runtime: runtime.version, helperPath: installed }
  }
  const zipBytes = await fetchRelease(fetchImpl, RELEASE_ZIP_URL, 60_000, signal)
  verifyArchiveDigest(zipBytes)
  const executable = await installHelper({ zipBytes, home, signal, ensureOwnership: ensureOwnershipFn })
  signal?.throwIfAborted()
  await ensureWindowsComponents(editor, executable, signal)
  return { skipped: false, reused: false, runtime: runtime.version, helperPath: executable }
}

export async function apply(ctx) {
  registerAutomaticSetup(ctx, async ({ signal }) => {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const result = await setup({ ctx, signal, home })
    signal.throwIfAborted()
    if (!result.skipped) await recordSetupResult(home, result)
    return result
  })
}
