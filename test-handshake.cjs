// Mirror DSH 0.3.0-rc.1 on native Windows, including the Host lifetime argument.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { createConnection } = require('node:net')
const { resolve, dirname } = require('node:path')
const { createInterface } = require('node:readline')

async function nextFrame(lines, label) {
  const { value, done } = await lines.next()
  assert.ok(!done, `Helper closed the connection before ${label}`)
  return JSON.parse(value)
}

async function main() {
  const exe = resolve(process.argv[2])
  const runtimeKey = createHash('sha256').update(readFileSync(exe)).digest('hex')
  const launcherId = randomUUID().replaceAll('-', '')
  const child = spawn(exe, ['--serve', '--instance-id', launcherId, '--runtime-key', runtimeKey,
    '--connect-timeout-ms', '15000', '--grace-ms', '2000', '--host-pid', String(process.pid)],
  { cwd: dirname(exe), stdio: ['pipe', 'pipe', 'inherit'] })
  let socket
  const timeout = setTimeout(() => { socket?.destroy(); child.kill() }, 20000)
  try {
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const ready = await Promise.race([nextFrame(output, 'launcher readiness'), new Promise((_, reject) => child.once('error', reject))])
    assert.equal(ready.type, 'ready')
    assert.equal(ready.protocol, 1)
    assert.equal(ready.launcherId, launcherId)
    assert.equal(ready.runtimeKey, runtimeKey)
    socket = createConnection(ready.endpoint)
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
    const send = frame => socket.write(JSON.stringify(frame) + '\n')
    send({ type: 'hello', protocol: 1, runtimeKey, config: {
      maxRequestBytes: 1048576, maxResponseBytes: 33554432, axTimeoutMs: 60000, textEventIntervalMs: 0,
      screenshotTimeoutMs: 60000, timeoutMs: 60000, graceMs: 60000, pollIntervalMs: 25, maxClickHoldMs: 5000,
      recentActivityWindowMs: 30000, activityReadKey: randomUUID(), inputGap: { show: 'off',
        activate: { quietForMs: 1000, maxWaitMs: 4000, events: 'keyboard' },
        useSystemInput: { quietForMs: 500, maxWaitMs: 1000, events: 'all' } },
    } })
    const hello = await nextFrame(lines, '0.3 handshake acknowledgement')
    assert.equal(hello.type, 'ready')
    assert.equal(hello.protocol, 1)
    assert.equal(hello.runtimeKey, runtimeKey)
    assert.equal(hello.instanceId, ready.instanceId)
    const id = randomUUID()
    send({ id, method: 'getCapabilities', params: {} })
    const reply = await nextFrame(lines, 'getCapabilities')
    assert.equal(reply.id, id)
    assert.equal(typeof reply.result?.permissions?.accessibility, 'boolean')
    send({ type: 'close' })
    assert.equal((await nextFrame(lines, 'close acknowledgement')).type, 'closed')
    console.log('RC Windows launch, handshake and getCapabilities passed', reply.result)
  } finally {
    clearTimeout(timeout)
    socket?.destroy()
    child.stdin.end()
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
