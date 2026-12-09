import { assert, test } from 'orca/testing'
import { parseStatus } from './status'

const PROMPT = `$ sh -c 'while :; do echo "[peer""-bridge] connecting"; ssh -N jump; done'`

test('is connecting right after the terminal opened', () => {
  assert.equal(parseStatus([]).state, 'connecting')
  assert.equal(parseStatus([PROMPT]).state, 'connecting')
  assert.equal(parseStatus([PROMPT, '[peer-bridge] connecting']).state, 'connecting')
})

test('is connected once ssh authenticated and nothing failed since', () => {
  const status = parseStatus([
    PROMPT,
    '[peer-bridge] connecting',
    'Authenticated to jump.example.com ([203.0.113.7]:22) using "publickey".'
  ])
  assert.equal(status.state, 'connected')
  assert.match(status.detail, /jump\.example\.com/)
})

test('reports a forwarding failure as an error', () => {
  const status = parseStatus([
    '[peer-bridge] connecting',
    'Authenticated to jump ([203.0.113.7]:22) using "publickey".',
    'Error: remote port forwarding failed for listen port 16768',
    '[peer-bridge] disconnected (exit 255), retrying in 5s'
  ])
  assert.equal(status.state, 'error')
  assert.match(status.detail, /remote port forwarding failed/)
})

test('reports authentication and DNS problems', () => {
  assert.equal(parseStatus(['[peer-bridge] connecting', 'me@jump: Permission denied (publickey).']).state, 'error')
  assert.equal(
    parseStatus(['[peer-bridge] connecting', 'ssh: Could not resolve hostname jump: nodename nor servname provided']).state,
    'error'
  )
  assert.equal(parseStatus(['[peer-bridge] connecting', 'Host key verification failed.']).state, 'error')
})

test('a drop without a known reason is still an error', () => {
  const status = parseStatus([
    '[peer-bridge] connecting',
    'Authenticated to jump ([203.0.113.7]:22) using "publickey".',
    '[peer-bridge] disconnected (exit 255), retrying in 5s'
  ])
  assert.equal(status.state, 'error')
  assert.match(status.detail, /exit 255/)
})

test('only the newest attempt counts', () => {
  const status = parseStatus([
    '[peer-bridge] connecting',
    'ssh: connect to host jump port 22: Operation timed out',
    '[peer-bridge] disconnected (exit 255), retrying in 5s',
    '[peer-bridge] connecting',
    'Authenticated to jump ([203.0.113.7]:22) using "publickey".'
  ])
  assert.equal(status.state, 'connected')
})

test('keeps details short and free of control characters', () => {
  const status = parseStatus(['[peer-bridge] connecting', `Permission denied \u001b[31m${'x'.repeat(500)}`])
  assert.equal(status.state, 'error')
  assert.ok(status.detail.length <= 200)
  assert.equal(/[\u0000-\u001f\u007f]/.test(status.detail), false)
})

test('a local port already in use is an error', () => {
  const status = parseStatus([
    '[peer-bridge] connecting',
    'bind [127.0.0.1]:16769: Address already in use',
    'channel_setup_fwd_listener_tcpip: cannot listen to port: 16769',
    'Could not request local forwarding.'
  ])
  assert.equal(status.state, 'error')
  assert.match(status.detail, /Address already in use/)
})

test('a second loop reports the one already running', () => {
  const status = parseStatus(['[peer-bridge] already running in another terminal (pid 4242)'])
  assert.equal(status.state, 'error')
  assert.match(status.detail, /already running in another terminal \(pid 4242\)/)
})
