// Runs src/worker.ts's activate(orca) over a mock host.
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const SETTINGS = {
  sshTarget: 'jump',
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 16768,
  peerPort: 16769,
  workspaceId: '',
  autoConnect: false
}

const CONNECTED_LINES = ['[peer-bridge] connecting', 'Authenticated to jump ([203.0.113.7]:22) using "publickey".']

type Settings = Record<string, string | number | boolean>

function host(overrides: { settings?: Settings; lines?: string[]; readFails?: boolean } = {}) {
  return mockHost({
    settings: { ...SETTINGS, ...(overrides.settings ?? {}) },
    results: {
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: [] },
      'workspace.list': { workspaces: [], truncated: false },
      'terminal.create': { terminalId: 'term-1' },
      'terminal.read': overrides.readFails
        ? () => {
            throw hostError('action_failed', 'no such terminal')
          }
        : { lines: overrides.lines ?? CONNECTED_LINES, truncated: false },
      'terminal.close': { closed: true },
      'statusBar.update': { ok: true }
    }
  })
}

test('reports off before anything ran', async () => {
  const worker = await mountWorker(main, { host: host() })
  const status = await worker.request('bridge.status')
  assert.equal(status.state, 'off')
  assert.equal(status.pairCommand, 'orca pair --address ws://127.0.0.1:16768')
  assert.equal(status.peerUrl, 'ws://127.0.0.1:16769')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('connect opens one tunnel terminal in the focused workspace', async () => {
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'connected')

  const created = mock.callsOf('terminal.create') as { workspaceId: string; command: string }[]
  assert.equal(created.length, 1)
  assert.equal(created[0].workspaceId, 'ws-1')
  assert.match(created[0].command, /ssh -tt .*-R 127\.0\.0\.1:16768:127\.0\.0\.1:6768/)

  await worker.request('bridge.connect')
  assert.equal(mock.callsOf('terminal.create').length, 1, 'a second connect reuses the running tunnel')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('disconnect closes the terminal and reports off', async () => {
  const mock = host()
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
  assert.equal(mock.callsOf('terminal.create').length, 0)
  await worker.deactivate()
})

test('a terminal that went away counts as off', async () => {
  const worker = await mountWorker(main, { host: host({ readFails: true }) })
  await worker.request('bridge.connect')
  const status = await worker.request('bridge.status')
  assert.equal(status.state, 'off')
  await worker.deactivate()
})

test('shows errors from the tunnel output', async () => {
  const lines = ['[peer-bridge] connecting', 'me@jump: Permission denied (publickey).']
  const worker = await mountWorker(main, { host: host({ lines }) })
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'error')
  assert.match(status.detail, /Permission denied/)
  await worker.deactivate()
})

test('updates the status bar and tells open panels', async () => {
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const bar = mock.callsOf('statusBar.update') as { id: string; text: string }[]
  assert.equal(bar[bar.length - 1].text, 'Bridge: connected')
  assert.ok(worker.posts.some((post) => post.event === 'bridge.changed'))
  await worker.deactivate()
})

test('commands toggle the tunnel and print the pairing command', async () => {
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  assert.match(String(await worker.command('peer-bridge.toggle')), /connected/i)
  assert.match(String(await worker.command('peer-bridge.toggle')), /off/i)
  assert.match(String(await worker.command('peer-bridge.pairCommand')), /Share this Orca/)
  await worker.deactivate()
})

test('auto-connect opens the tunnel when the worker starts', async () => {
  const mock = host({ settings: { autoConnect: true } })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.status')
  assert.equal(mock.callsOf('terminal.create').length, 1)
  await worker.deactivate()
})

const PEER_LINK = (() => {
  const json = JSON.stringify({ v: 2, endpoint: 'ws://127.0.0.1:16769', token: 't'.repeat(80) })
  return `orca://pair?code=${btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
})()

test('createLink runs orca pair in a helper terminal, returns the link and closes it', async () => {
  const chunks = (PEER_LINK.match(/.{1,40}/g) ?? []).map((chunk) => `[peer-bridge:pair] L ${chunk}`)
  const mock = host({ lines: [...chunks, '[peer-bridge:pair] END'] })
  const worker = await mountWorker(main, { host: mock })
  const answer = await worker.request('bridge.createLink')
  assert.equal(answer.link, PEER_LINK)
  const created = mock.callsOf('terminal.create') as { command: string }[]
  assert.match(created[0].command, /orca pair --address ws:\/\/127\.0\.0\.1:16768 --json/)
  assert.deepEqual(mock.callsOf('terminal.close'), [{ terminalId: 'term-1' }])
  await worker.deactivate()
})

test('addPeer refuses while the tunnel is down', async () => {
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  await assert.rejects(worker.request('bridge.addPeer', { link: PEER_LINK }), /Connect the tunnel first/)
  assert.equal(mock.callsOf('terminal.create').length, 0)
  await worker.deactivate()
})

test('addPeer checks the link before any terminal runs it', async () => {
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  await assert.rejects(worker.request('bridge.addPeer', { link: `${PEER_LINK}'; reboot` }), /not an Orca pairing link/)
  assert.equal(mock.callsOf('terminal.create').length, 1, 'only the tunnel terminal')
  await worker.deactivate()
})

test('addPeer saves the other computer and closes the helper terminal', async () => {
  const mock = host({ lines: [...CONNECTED_LINES, '[peer-bridge:add] OK', '[peer-bridge:add] END'] })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const answer = await worker.request('bridge.addPeer', { link: PEER_LINK })
  assert.equal(answer.name, 'peer-bridge-16769')
  const created = mock.callsOf('terminal.create') as { command: string }[]
  assert.equal(created.length, 2)
  assert.match(created[1].command, /orca environment add --name peer-bridge-16769 --pairing-code "orca:\/\/pair\?code=/)
  assert.equal(mock.callsOf('terminal.close').length, 1)
  await worker.deactivate()
})

test('share sends this Orca to the other computer when both tunnels are up', async () => {
  const lines = [...CONNECTED_LINES, '[peer-bridge:peer] online', '[peer-bridge:share] OK', '[peer-bridge:share] END']
  const mock = host({ lines })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const status = await worker.request('bridge.share')
  assert.equal(status.shared, true)
  assert.equal(status.peer, 'online')
  const created = mock.callsOf('terminal.create') as { command: string }[]
  assert.match(created[1].command, /dd of=\.peer-bridge\/inbox-16769/)
  assert.equal(mock.callsOf('terminal.close').length, 1, 'only the helper terminal closes')
  await worker.deactivate()
})

test('share refuses while the other computer is offline', async () => {
  const mock = host({ lines: [...CONNECTED_LINES, '[peer-bridge:peer] offline'] })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  await assert.rejects(worker.request('bridge.share'), /not connected/)
  assert.equal(mock.callsOf('terminal.create').length, 1)
  await worker.deactivate()
})

test('a link the other computer shared is added once, automatically', async () => {
  const chunks = (PEER_LINK.match(/.{1,40}/g) ?? []).map((chunk) => `[peer-bridge:offer] L ${chunk}`)
  const lines = [...CONNECTED_LINES, ...chunks, '[peer-bridge:offer] END', '[peer-bridge:add] OK', '[peer-bridge:add] END']
  const mock = host({ lines })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  const status = await worker.request('bridge.status')
  assert.equal(status.access, 'peer-bridge-16769')
  await worker.request('bridge.status')
  const adds = (mock.callsOf('terminal.create') as { command: string }[]).filter((call) => call.command.includes('environment add'))
  assert.equal(adds.length, 1, 'the same link is never added twice')
  await worker.deactivate()
})

test('a busy Orca never makes the worker forget its tunnel or start a second one', async () => {
  let busy = false
  const mock = mockHost({
    settings: SETTINGS,
    results: {
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: [] },
      'workspace.list': { workspaces: [], truncated: false },
      'terminal.create': { terminalId: 'term-1' },
      'terminal.read': () => {
        if (busy) throw hostError('runtime_unavailable', 'this Orca host cannot run workspace actions now')
        return { lines: CONNECTED_LINES, truncated: false }
      },
      'terminal.close': { closed: true },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.connect')
  busy = true
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'connected', 'keeps the last known state')
  assert.equal(mock.callsOf('terminal.create').length, 1)
  await worker.deactivate()
})

test('connect adopts a tunnel terminal it lost track of instead of starting another', async () => {
  const mock = mockHost({
    settings: SETTINGS,
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'main',
        displayName: 'demo',
        terminals: [{ id: 'term-old', title: 'Peer Bridge tunnel' }]
      },
      'workspace.list': { workspaces: [], truncated: false },
      'terminal.create': { terminalId: 'term-new' },
      'terminal.read': { lines: CONNECTED_LINES, truncated: false },
      'terminal.close': { closed: true },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host: mock })
  const status = await worker.request('bridge.connect')
  assert.equal(status.state, 'connected')
  assert.equal(mock.callsOf('terminal.create').length, 0)
  assert.deepEqual(mock.callsOf('terminal.read')[0], { terminalId: 'term-old', maxLines: 150 })
  await worker.deactivate()
})
