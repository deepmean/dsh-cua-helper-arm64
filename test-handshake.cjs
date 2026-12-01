const { createHash } = require('node:crypto')
const { createReadStream, cpSync, mkdirSync, rmSync } = require('node:fs')
const { spawn } = require('node:child_process')
const net = require('node:net')
const path = require('node:path')

const source = process.argv[2]
if (!source) throw new Error('usage: node test-handshake.cjs <helper.exe>')
const root = path.join(process.cwd(), '.cua-handshake-test')
rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })
cpSync(path.dirname(source), root, { recursive: true })
const exe = path.join(root, path.basename(source))

const digest = () => new Promise((resolve, reject) => {
  const hash = createHash('sha256')
  createReadStream(exe).on('data', chunk => hash.update(chunk))
    .on('end', () => resolve(hash.digest('hex'))).on('error', reject)
})
const waitForReady = child => new Promise((resolve, reject) => {
  let text = ''
  child.stdout.on('data', chunk => {
    text += chunk.toString()
    const newline = text.indexOf('\n')
    if (newline >= 0) resolve(JSON.parse(text.slice(0, newline)))
  })
  child.once('error', reject)
  child.once('exit', (code, signal) => reject(new Error(`serve exited (${code}, ${signal})`)))
})

;(async () => {
  const runtime = await digest()
  const args = ['--runtime-key', runtime, '--connect-timeout-ms', '10000', '--grace-ms', '2000']
  const instance = '0123456789abcdef0123456789abcdef'
  const serve = spawn(exe, ['--serve', '--instance-id', instance, ...args], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] })
  serve.stderr.on('data', chunk => process.stderr.write(`[serve] ${chunk}`))
  const ready = await waitForReady(serve)
  console.log('ready', JSON.stringify(ready))
  const socket = net.createConnection(ready.endpoint)
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve).once('error', reject)
  })
  const hello = {
    type: 'hello', protocol: 1, runtimeKey: runtime,
    config: {
      maxRequestBytes: 1048576, maxResponseBytes: 33554432, axTimeoutMs: 60000,
      textEventIntervalMs: 0, screenshotTimeoutMs: 60000, timeoutMs: 60000,
      graceMs: 60000, pollIntervalMs: 25, launchWaitMs: 60000, maxClickHoldMs: 5000,
    },
  }
  socket.write(`${JSON.stringify(hello)}\n`)
  const reply = await new Promise((resolve, reject) => {
    let text = ''
    socket.on('data', chunk => { text += chunk.toString(); if (text.includes('\n')) resolve(text.trim()) })
      .once('error', reject)
  })
  console.log('reply', reply)
  socket.end()
  serve.stdin.end()
  serve.kill()
})().catch(error => { console.error(error.stack); process.exitCode = 1 })
