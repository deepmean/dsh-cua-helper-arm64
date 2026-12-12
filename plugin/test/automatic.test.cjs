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

test('cold Host readiness starts setup before the first agent and shares pending work', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let ready, runs = 0, complete
  ctx.get = key => key === 'appReady' ? { onReady(fn) { ready = fn; return () => { ready = undefined } } } : undefined
  const pending = new Promise(resolve => { complete = resolve })
  const engine = registerAutomaticSetup(ctx, async () => { runs++; await pending; return { helperPath: 'ready.exe' } })
  assert.equal(runs, 0)
  ready?.()
  await nextTurn()
  assert.equal(runs, 1)
  const first = ctx.listeners.get('agent/created')({})
  complete()
  await first
  assert.equal(engine.snapshot().phase, 'ready')
  assert.equal(runs, 1)
  await ctx.dispose()
  assert.equal(ready, undefined)
})

test('an already-ready HMR callback waits for the manager event outside the transaction', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let runs = 0
  ctx.get = key => key === 'appReady' ? { onReady(fn) { fn(); return () => {} } } : undefined
  registerAutomaticSetup(ctx, async () => { runs++; return { helperPath: 'active.exe' } })
  await nextTurn()
  assert.equal(runs, 0)
  ctx.listeners.get('plugin-manager/changed')({ reason: 'plugin' })
  await nextTurn()
  assert.equal(runs, 1)
  await ctx.dispose()
})

test('a disabled provider is checked again after it is enabled', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let enabled = false
  const setup = registerAutomaticSetup(ctx, async () => enabled
    ? { helperPath: 'rc.exe' } : { skipped: true, reason: 'Windows provider disabled' })
  await setup.run()
  assert.equal(setup.snapshot().phase, 'skipped')
  enabled = true
  ctx.listeners.get('plugin-manager/changed')({ reason: 'plugin' })
  await nextTurn()
  assert.equal(setup.snapshot().phase, 'ready')
  await ctx.dispose()
})

test('a watcher-installed setup without a manager event completes on an existing session step', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  const hmr = new AsyncLocalStorage()
  ctx.get = key => key === 'appReady' ? { onReady(fn) { fn(); return () => {} } } : undefined
  const calls = []
  hmr.run(true, () => {
    registerAutomaticSetup(ctx, async () => { calls.push(hmr.getStore()); return { helperPath: 'rc.exe' } })
    ctx.listeners.get('hmr/reload')(new Map())
  })
  await nextTurn()
  assert.deepEqual(calls, [])
  const step = ctx.listeners.get('agent/pre-step')
  const decision = { kind: 'enter', messages: [] }
  assert.equal(await step({}, async () => decision), decision)
  assert.equal(await step({}, async () => decision), decision)
  assert.deepEqual(calls, [undefined])
  await ctx.dispose()
})

test('watcher reloads schedule setup outside the HMR context and ignore self-notifications', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const hmr = new AsyncLocalStorage()
  const ctx = context()
  const seen = []
  const setup = registerAutomaticSetup(ctx, async () => {
    seen.push(hmr.getStore())
    hmr.run(true, () => ctx.listeners.get('app-boot/config-reload')?.())
    return { helperPath: 'rc.exe' }
  })
  hmr.run(true, () => ctx.listeners.get('app-boot/config-reload')?.())
  await nextTurn()
  await nextTurn()
  assert.equal(setup.snapshot().phase, 'ready')
  assert.deepEqual(seen, [undefined])
  await ctx.dispose()
})

test('unloading inside HMR releases its queue before pending work finishes', async () => {
  const { registerAutomaticSetup } = await import('../automatic.js')
  const ctx = context()
  let release
  const queue = new Promise(resolve => { release = resolve })
  const setup = registerAutomaticSetup(ctx, async ({ signal }) => {
    await queue
    signal.throwIfAborted()
    return { helperPath: 'stale.exe' }
  })
  const pending = setup.run()
  await Promise.resolve()
  const disposing = ctx.dispose()
  try { assert.equal(await Promise.race([disposing.then(() => 'released'), nextTurn('blocked')]), 'released') }
  finally { release(); await Promise.all([pending, disposing]) }
  assert.equal(ctx.messages.length, 0)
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
    await recordSetupResult(home, { helperPath: 'C:\\helper.exe', runtime: '4.8.1', dshVersion: '0.3.0-rc.1', architecture: 'arm64', source: 'release' })
    const receipt = JSON.parse(await fs.readFile(path.join(home, 'cua-helper', 'automatic-setup.json'), 'utf8'))
    assert.equal(receipt.helperPath, 'C:\\helper.exe')
    assert.equal(receipt.runtime, '4.8.1')
    assert.equal(receipt.dshVersion, '0.3.0-rc.1')
    assert.equal(receipt.architecture, 'arm64')
    assert.equal(receipt.source, 'release')
    assert.ok(Number.isFinite(Date.parse(receipt.completedAt)))
  } finally {
    await fs.rm(home, { recursive: true, force: true })
  }
})
