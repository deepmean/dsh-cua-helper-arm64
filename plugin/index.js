import { execFile as execFileCallback } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFile = promisify(execFileCallback)

export const RUNTIME_URL = 'https://dotnet.microsoft.com/en-us/download/dotnet/10.0/thank-you/runtime-desktop-10.0.15-windows-arm64-installer'
export const RELEASE_ZIP_URL = 'https://github.com/deepmean/dsh-cua-helper-arm64/releases/download/cua-helper-build-46812970377-1/cua-helper-win-arm64-framework.zip'
export const RELEASE_SHA256 = '43fbbf2c8c2e77c9871640d30307d1221449f1f41a6ff7f2503a0ff8697e217f'
export const RUNTIME_NAME = 'Microsoft.WindowsDesktop.App'
// Keep the framework-dependent helper beside an existing self-contained helper
// so setup can update without terminating a running provider-owned process.
export const HELPER_RELATIVE_PATH = join('cua-helper', 'win-arm64-framework')

export const inject = ['configEditor']

export function isSupportedHost(platform = process.platform, arch = process.arch) {
  return platform === 'win32' && arch === 'arm64'
}

export async function detectRuntime(exec = defaultExec) {
  const output = await exec('dotnet', ['--list-runtimes'])
  const versions = [...String(output).matchAll(/Microsoft\.WindowsDesktop\.App\s+(10\.\d+(?:\.\d+)?)/g)].map(match => match[1])
  return versions.length === 0 ? { installed: false } : { installed: true, version: versions.sort(compareVersions).at(-1) }
}

function compareVersions(left, right) {
  return left.split('.').map(Number).map((value, index) => value - Number(right.split('.')[index] ?? 0)).find(value => value !== 0) ?? 0
}

async function defaultExec(command, args) {
  const result = await execFile(command, args, { windowsHide: true })
  return result.stdout
}

export async function verifyManifest(root, manifest) {
  for (const [relative, expected] of Object.entries(manifest.files ?? {})) {
    const bytes = await readFile(join(root, relative))
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== expected.toLowerCase()) throw new Error(`SHA-256 mismatch for ${relative}`)
  }
  const executable = join(root, manifest.executable ?? 'dsh-cua-windows.exe')
  return executable
}

export function verifyArchiveDigest(bytes, expected = RELEASE_SHA256) {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected.toLowerCase()) throw new Error(`CUA helper release archive SHA-256 mismatch: ${actual}`)
  return true
}

export async function installHelper({ zipBytes, home, extractArchive = extractZip }) {
  const parent = join(home, HELPER_RELATIVE_PATH)
  await mkdir(dirname(parent), { recursive: true })
  const stage = await mkdtemp(join(dirname(parent), '.stage-'))
  const zipPath = join(stage, 'helper.zip')
  const payload = join(stage, 'payload')
  try {
    await writeFile(zipPath, zipBytes)
    await extractArchive(zipPath, payload)
    const manifest = JSON.parse(await readFile(join(payload, 'cua-helper.json'), 'utf8'))
    const executable = await verifyManifest(payload, manifest)
    const previous = `${parent}.previous`
    await rm(previous, { recursive: true, force: true })
    let movedPrevious = false
    await rename(parent, previous).then(() => { movedPrevious = true }).catch(error => { if (error.code !== 'ENOENT') throw error })
    try {
      await rename(payload, parent)
    } catch (error) {
      if (movedPrevious) await rename(previous, parent).catch(restoreError => {
        throw new AggregateError([error, restoreError], 'Helper install failed and the previous helper could not be restored')
      })
      throw error
    }
    await rm(previous, { recursive: true, force: true })
    return join(parent, manifest.executable ?? 'dsh-cua-windows.exe')
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    throw error
  }
}

async function extractZip(zipPath, destination) {
  const quote = value => `'${value.replaceAll("'", "''")}'`
  await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `New-Item -ItemType Directory -Force -Path ${quote(destination)} | Out-Null; Expand-Archive -LiteralPath ${quote(zipPath)} -DestinationPath ${quote(destination)} -Force`],
  { windowsHide: true })
}

export async function configureWindowsProvider(editor, entry, helperPath) {
  if (!editor || !entry) throw new Error('The cua-windows configuration entry is unavailable')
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

export async function waitForWindowsProvider(readEntries, { attempts = 12, delayMs = 1000, delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const entry = findWindowsProviderEntry(readEntries())
    if (entry) return entry
    if (attempt + 1 < attempts) await delay(delayMs)
  }
  throw new Error('The cua-windows configuration entry did not appear after profile composition')
}

export async function setup({ ctx, platform = process.platform, arch = process.arch, fetchImpl = fetch, home = process.env.DSH_HOME || join(homedir(), '.dsh') } = {}) {
  if (!isSupportedHost(platform, arch)) return { skipped: true, reason: 'Windows ARM64 is required' }
  let runtime
  try { runtime = await detectRuntime() } catch { runtime = { installed: false } }
  if (!runtime.installed) throw new Error(`Install .NET 10 Windows Desktop Runtime (ARM64): ${RUNTIME_URL}`)
  const editor = ctx?.get?.('configEditor') ?? ctx?.configEditor
  if (!editor?.entries) throw new Error('DSH configEditor is unavailable; helper was not downloaded')
  const entry = await waitForWindowsProvider(() => editor.entries())
  const response = await fetchImpl(RELEASE_ZIP_URL)
  if (!response.ok) throw new Error(`Could not download CUA helper (${response.status}) from ${RELEASE_ZIP_URL}`)
  const zipBytes = Buffer.from(await response.arrayBuffer())
  verifyArchiveDigest(zipBytes)
  const executable = await installHelper({ zipBytes, home })
  await configureWindowsProvider(editor, entry, executable)
  return { skipped: false, runtime: runtime.version, helperPath: executable }
}

export function registerSetupCommand(ctx, runSetup = () => setup({ ctx })) {
  return ctx.commands.register({
    name: 'cua-helper-setup',
    description: 'Download and configure the lightweight Windows ARM64 Computer Use helper',
    handler: async ({ signal }) => {
      try {
        signal.throwIfAborted()
        const result = await runSetup()
        if (result.skipped) return { kind: 'error', text: result.reason }
        return { kind: 'success', text: `CUA helper configured: ${result.helperPath}` }
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

export function registerSetupOnAgentCreated(ctx, runSetup) {
  let completed = false
  let pending
  ctx.on('agent/created', async () => {
    if (completed) return
    if (!pending) pending = Promise.resolve().then(runSetup)
    try {
      await pending
      completed = true
    } catch (error) {
      ctx.logger?.warn?.('Windows CUA helper setup failed; it will retry on the next Agent start', error)
    } finally {
      pending = undefined
    }
  })
}

export async function apply(ctx) {
  const dispose = registerSetupCommand(ctx)
  ctx.effect(() => dispose)
}
