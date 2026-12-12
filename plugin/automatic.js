import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function recordSetupResult(home, result) {
  await mkdir(join(home, 'cua-helper'), { recursive: true })
  await writeFile(join(home, 'cua-helper', 'automatic-setup.json'), JSON.stringify({
    completedAt: new Date().toISOString(), helperPath: result.helperPath, runtime: result.runtime,
    dshVersion: result.dshVersion, architecture: result.architecture, source: result.source,
  }, null, 2))
}

export function registerAutomaticSetup(ctx, runSetup, { now = Date.now, retryDelayMs = 30_000 } = {}) {
  const lifetime = new AbortController()
  let pending
  let scheduled
  let retryAt = 0
  let state = { phase: 'waiting' }

  const run = () => {
    if (lifetime.signal.aborted || state.phase === 'ready') return Promise.resolve()
    if (pending) return pending
    if (now() < retryAt) return Promise.resolve()
    state = { phase: 'running' }
    pending = Promise.resolve().then(() => {
      lifetime.signal.throwIfAborted()
      return runSetup({ signal: lifetime.signal })
    }).then(result => {
      lifetime.signal.throwIfAborted()
      state = { phase: result?.skipped ? 'skipped' : 'ready', result }
      if (!result?.skipped) ctx.logger?.info?.(`CUA helper automatically configured: ${result?.helperPath}`)
    }).catch(error => {
      if (lifetime.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      state = { phase: 'failed', error: message }
      retryAt = now() + retryDelayMs
      ctx.logger?.warn?.(`CUA helper automatic setup: ${message}`)
    }).finally(() => { pending = undefined })
    return pending
  }

  // The manager event is outside its HMR transaction. Defer one turn so its
  // profile file lock is released before configEditor starts its own write.
  const schedule = () => {
    if (scheduled || lifetime.signal.aborted) return
    scheduled = setImmediate(() => { scheduled = undefined; void run() })
  }
  // setImmediate alone inherits HMR's transaction marker. Capture a clean
  // context at boot or after the manager releases the HMR transaction.
  let outsideReload = AsyncLocalStorage.snapshot()
  let registering = true
  const unsubscribe = ctx.get?.('appReady')?.onReady?.(() => {
    if (registering) { outsideReload = undefined; return }
    outsideReload = AsyncLocalStorage.snapshot()
    schedule()
  })
  registering = false
  ctx.on('plugin-manager/changed', () => {
    outsideReload = AsyncLocalStorage.snapshot()
    schedule()
  })
  const afterReload = () => {
    if (!pending && state.phase !== 'ready') outsideReload?.(schedule)
  }
  ctx.on('app-boot/config-reload', afterReload)
  ctx.on('hmr/reload', afterReload)
  ctx.on('agent/created', async () => { await run() })
  // A new module loaded by a file watcher may have no manager event. Use the
  // next existing session step, which executes outside the reload transaction.
  ctx.on('agent/pre-step', async (_payload, next) => {
    if (!outsideReload && state.phase !== 'ready') await run()
    return next()
  })
  ctx.effect(() => () => {
    lifetime.abort()
    unsubscribe?.()
    clearImmediate(scheduled)
    outsideReload = undefined
    // The disposer can hold the same queue that an edit needs to finish.
    // run() owns rejection handling, and queued edits check the lifetime.
  })
  return { run, snapshot: () => ({ ...state }) }
}
