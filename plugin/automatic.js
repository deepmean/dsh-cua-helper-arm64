import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function recordSetupResult(home, result) {
  await mkdir(join(home, 'cua-helper'), { recursive: true })
  await writeFile(join(home, 'cua-helper', 'automatic-setup.json'), JSON.stringify({
    completedAt: new Date().toISOString(), helperPath: result.helperPath, runtime: result.runtime,
  }, null, 2))
}

export function registerAutomaticSetup(ctx, runSetup, { now = Date.now, retryDelayMs = 30_000 } = {}) {
  const lifetime = new AbortController()
  let pending
  let scheduled
  let retryAt = 0
  let state = { phase: 'waiting' }

  const run = () => {
    if (lifetime.signal.aborted || state.phase === 'ready' || state.phase === 'skipped') return Promise.resolve()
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
  ctx.on('plugin-manager/changed', () => {
    if (scheduled || lifetime.signal.aborted) return
    scheduled = setImmediate(() => { scheduled = undefined; void run() })
  })
  ctx.on('agent/created', async () => { await run() })
  ctx.effect(() => async () => {
    lifetime.abort()
    clearImmediate(scheduled)
    await pending
  })
  return { run, snapshot: () => ({ ...state }) }
}
