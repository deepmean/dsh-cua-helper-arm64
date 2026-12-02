const test = require('node:test')
const assert = require('node:assert/strict')
const { AsyncLocalStorage } = require('node:async_hooks')
const { setImmediate: nextTurn } = require('node:timers/promises')

function context() {
  const listeners = new Map()
  const cleanups = []
  const messages = []
  return {
    listeners, messages,
    on(name, callback) { listeners.set(name, callback) },
    effect(start) { cleanups.push(start()) },
    logger: { info: message => messages.push(message), warn: message => messages.push(message) },
    async dispose() { for (const cleanup of cleanups) await cleanup?.() },
  }
}

test('bundle patch bootstraps only setup before helperPath exists', async () => {
  const { readFile } = require('node:fs/promises')
  const { join } = require('node:path')
  const patch = await readFile(join(__dirname, '../cordis.patch.yml'), 'utf8')
  assert.match(patch, /id: cua-helper-setup/)
  assert.doesNotMatch(patch, /id: cua-windows/)
  assert.doesNotMatch(patch, /id: cua-provider-registry/)
  assert.doesNotMatch(patch, /id: ui-cua/)
  assert.doesNotMatch(patch, /id: commands/)
})

test('automatic setup starts after the manager HMR transaction and file lock finish', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const hmr = new AsyncLocalStorage()
  const ctx = context()
  let runs = 0
  let automatic
  hmr.run(true, () => {
    automatic = registerAutomaticSetup(ctx, async () => {
      assert.equal(hmr.getStore(), undefined)
      runs++
      return { helperPath: 'C:\\helper.exe' }
    })
  })
  const configure = operation => hmr.run(true, operation)
  await configure(async () => { await nextTurn() })
  ctx.listeners.get('plugin-manager/changed')({ reason: 'install' })
  assert.equal(runs, 0)
  await nextTurn()
  assert.equal(runs, 1)
  assert.equal(automatic.snapshot().phase, 'ready')
  await ctx.dispose()
})

test('agent startup automatically awaits setup and shares an in-flight install', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let finish
  let runs = 0
  const gate = new Promise(resolve => { finish = resolve })
  const automatic = registerAutomaticSetup(ctx, async () => {
    runs++
    await gate
    return { helperPath: 'C:\\helper.exe' }
  })
  const first = ctx.listeners.get('agent/created')({})
  const second = ctx.listeners.get('agent/created')({})
  await Promise.resolve()
  assert.equal(runs, 1)
  assert.equal(automatic.snapshot().phase, 'running')
  finish()
  await Promise.all([first, second])
  await ctx.listeners.get('agent/created')({})
  assert.equal(runs, 1)
  assert.equal(automatic.snapshot().phase, 'ready')
  await ctx.dispose()
})

test('missing Runtime is reported without failing agent creation and retries on a later event', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let time = 100
  let runs = 0
  const automatic = registerAutomaticSetup(ctx, async () => {
    if (++runs === 1) throw new Error('Install Runtime: https://dotnet.microsoft.com/download')
    return { helperPath: 'C:\\helper.exe' }
  }, { now: () => time, retryDelayMs: 1000 })
  await ctx.listeners.get('agent/created')({})
  assert.equal(automatic.snapshot().phase, 'failed')
  assert.ok(ctx.messages.some(message => message.includes('https://dotnet.microsoft.com/download')))
  await ctx.listeners.get('agent/created')({})
  assert.equal(runs, 1)
  time += 1001
  await ctx.listeners.get('agent/created')({})
  assert.equal(runs, 2)
  assert.equal(automatic.snapshot().phase, 'ready')
  await ctx.dispose()
})

test('unloading plugin cancels scheduled automatic setup', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let runs = 0
  registerAutomaticSetup(ctx, async () => { runs++; return {} })
  ctx.listeners.get('plugin-manager/changed')({ reason: 'plugin' })
  await ctx.dispose()
  await nextTurn()
  assert.equal(runs, 0)
})

test('unloading plugin aborts an in-flight automatic task', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let receivedSignal
  registerAutomaticSetup(ctx, async ({ signal }) => {
    receivedSignal = signal
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    signal.throwIfAborted()
  })
  const running = ctx.listeners.get('agent/created')({})
  await Promise.resolve()
  await ctx.dispose()
  await running
  assert.equal(receivedSignal.aborted, true)
})

test('automatic success records a diagnostic receipt with the completed helper path', async () => {
  const { recordSetupResult } = await import('../automatic.js')
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const home = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'cua-auto-receipt-'))
  try {
    await recordSetupResult(home, { helperPath: 'C:\\helper.exe', runtime: '10.0.15' })
    const receipt = JSON.parse(await fs.readFile(path.join(home, 'cua-helper', 'automatic-setup.json'), 'utf8'))
    assert.equal(receipt.helperPath, 'C:\\helper.exe')
    assert.equal(receipt.runtime, '10.0.15')
    assert.ok(Number.isFinite(Date.parse(receipt.completedAt)))
  } finally {
    await fs.rm(home, { recursive: true, force: true })
  }
})
