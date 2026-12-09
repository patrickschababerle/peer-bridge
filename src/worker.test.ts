// Runs src/worker.ts's activate(orca) over a mock host.
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const SETTINGS = {
  sshTarget: 'jump',
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 16768,
  workspaceId: '',
  autoConnect: false
}

const AUTHENTICATED = ['[peer-bridge] connecting', 'Authenticated to jump ([203.0.113.7]:22) using "publickey".']
const PEERS = ['[peer-bridge:peers] BEGIN', '[peer-bridge:peers] P 16770 MacBook-Privat', '[peer-bridge:peers] END']
const CONNECTED_LINES = [...AUTHENTICATED, ...PEERS]

type Settings = Record<string, string | number | boolean>

interface HostOptions {
  settings?: Settings
  lines?: string[] | (() => string[])
  storage?: Record<string, unknown>
  terminals?: { id: string; title?: string }[]
  read?: () => { lines: string[]; truncated: boolean }
}

function host(overrides: HostOptions = {}) {
  const lines = overrides.lines ?? CONNECTED_LINES
  let created = 0
  return mockHost({
    settings: { ...SETTINGS, ...(overrides.settings ?? {}) },
    storage: overrides.storage as never,
    results: {
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: overrides.terminals ?? [] },
      'workspace.list': { workspaces: [], truncated: false },
      'terminal.create': () => ({ terminalId: `term-${++created}` }),
      'terminal.read': overrides.read ?? (() => ({ lines: typeof lines === 'function' ? lines() : lines, truncated: false })),
      'terminal.close': { closed: true },
      'statusBar.update': { ok: true }
    }
  })
}

const created = (mock: ReturnType<typeof host>) => mock.callsOf('terminal.create') as { workspaceId: string; command: string }[]

const PEER_LINK = (() => {
  const json = JSON.stringify({ v: 2, endpoint: 'ws://127.0.0.1:16770', token: 't'.repeat(80) })
  return `orca://pair?code=${btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
})()

test('reports off before anything ran', async () => {
  const worker = await mountWorker(main, { host: host() })
  const status = await worker.request('bridge.status')
  assert.equal(status.state, 'off')
  assert.equal(status.myPort, 16768)
  assert.deepEqual(status.peers, [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('picks a port automatically once and keeps it', async () => {
  const mock = host({ settings: { publishPort: 0 } })
  const worker = await mountWorker(main, { host: mock })
  const first = (await worker.request('bridge.status')).myPort
  assert.ok(first >= 17000 && first < 19000)
  assert.equal((await worker.request('bridge.status')).myPort, first)
  assert.equal(mock.data().storage.myPort, first)
  await worker.deactivate()
})

test('connect opens one tunnel and lists the computers the SSH host reports', async () => {
  const mock = host({ storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } } })
  const worker = await mountWorker(main, { host: mock })
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'connected')
  assert.deepEqual(status.peers.map((peer) => [peer.name, peer.online]), [['MacBook-Privat', true]])
  assert.equal(created(mock).length, 1)
  assert.match(created(mock)[0].command, /ssh -tt .*-R 127\.0\.0\.1:16768:127\.0\.0\.1:6768 -L 127\.0\.0\.1:16770:127\.0\.0\.1:16770/)

  await worker.request('bridge.connect')
  assert.equal(created(mock).length, 1, 'a second connect reuses the running tunnel')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('a computer seen for the first time makes the tunnel reconnect with its forward', async () => {
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const calls = created(mock)
  assert.equal(calls.length, 2, 'reconnected once')
  assert.ok(!calls[0].command.includes('-L'))
  assert.match(calls[1].command, /-L 127\.0\.0\.1:16770:127\.0\.0\.1:16770/)
  assert.deepEqual(mock.callsOf('terminal.close'), [{ terminalId: 'term-1' }])
  await worker.request('bridge.status')
  assert.equal(created(mock).length, 2, 'no further reconnects')
  await worker.deactivate()
})

test('disconnect closes the terminal and reports off', async () => {
  const mock = host({ storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } } })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const status = await worker.request('bridge.disconnect')
  assert.equal(status.state, 'off')
  assert.deepEqual(mock.callsOf('terminal.close'), [{ terminalId: 'term-1' }])
  await worker.deactivate()
})

test('invalid settings never reach a terminal', async () => {
  const mock = host({ settings: { sshTarget: 'jump;reboot' } })
  const worker = await mountWorker(main, { host: mock })
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'off')
  assert.ok(status.configErrors.length > 0)
  assert.equal(created(mock).length, 0)
  await worker.deactivate()
})

test('a busy Orca never makes the worker forget its tunnel or start a second one', async () => {
  let busy = false
  const mock = host({
    storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } },
    read: () => {
      if (busy) throw hostError('runtime_unavailable', 'this Orca host cannot run workspace actions now')
      return { lines: CONNECTED_LINES, truncated: false }
    }
  })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  busy = true
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'connected', 'keeps the last known state')
  assert.equal(created(mock).length, 1)
  await worker.deactivate()
})

test('connect adopts a tunnel terminal it lost track of instead of starting another', async () => {
  const mock = host({ terminals: [{ id: 'term-old', title: 'Peer Bridge tunnel' }], lines: AUTHENTICATED })
  const worker = await mountWorker(main, { host: mock })
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'connected')
  assert.equal(status.peersKnown, false, 'no list from the SSH host yet')
  assert.equal(created(mock).length, 0)
  assert.equal((mock.callsOf('terminal.read')[0] as { terminalId: string }).terminalId, 'term-old')
  await worker.deactivate()
})

test('share sends this Orca to an online computer and remembers it', async () => {
  const lines = [...CONNECTED_LINES, '[peer-bridge:share] OK', '[peer-bridge:share] END']
  const mock = host({ lines, storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } } })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const status = await worker.request('bridge.share', { port: 16770 })
  assert.equal(status.peers[0].shared, true)
  assert.match(created(mock)[1].command, /orca pair --address ws:\/\/127\.0\.0\.1:16768/)
  assert.equal(mock.callsOf('terminal.close').length, 1, 'only the helper terminal closes')
  await worker.deactivate()
})

test('share refuses a computer that is not online', async () => {
  const mock = host({ storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } } })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  await assert.rejects(worker.request('bridge.share', { port: 17500 }), /not connected/)
  await assert.rejects(worker.request('bridge.share', { port: 'x' } as unknown as { port: number }), /Pick a computer/)
  assert.equal(created(mock).length, 1)
  await worker.deactivate()
})

test('a link another computer shared is added once, automatically, under its name', async () => {
  const chunks = (PEER_LINK.match(/.{1,40}/g) ?? []).map((chunk) => `[peer-bridge:offer] L ${chunk}`)
  const lines = [...CONNECTED_LINES, ...chunks, '[peer-bridge:offer] END', '[peer-bridge:add] OK', '[peer-bridge:add] END']
  const mock = host({ lines, storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } } })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const status = await worker.request('bridge.status')
  assert.equal(status.peers[0].access, 'peer-MacBook-Privat')
  await worker.request('bridge.status')
  const adds = created(mock).filter((call) => call.command.includes('environment add'))
  assert.equal(adds.length, 1, 'the same link is never added twice')
  assert.match(adds[0].command, /--name peer-MacBook-Privat/)
  await worker.deactivate()
})

test('commands report the state and the computers online', async () => {
  const mock = host({ storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } } })
  const worker = await mountWorker(main, { host: mock })
  assert.match(String(await worker.command('peer-bridge.toggle')), /connected.*Online: MacBook-Privat/)
  assert.match(String(await worker.command('peer-bridge.toggle')), /off/)
  assert.match(String(await worker.command('peer-bridge.pairCommand')), /Share this Orca/)
  await worker.deactivate()
})

test('auto-connect opens the tunnel when the worker starts', async () => {
  const mock = host({ settings: { autoConnect: true }, storage: { peers: { '16770': { port: 16770, name: 'MacBook-Privat', access: null, shared: false } } } })
  const worker = await mountWorker(main, { host: mock })
  assert.equal(created(mock).length, 1)
  await worker.deactivate()
})
