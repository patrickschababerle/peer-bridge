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
  assert.match(created[0].command, /ssh -N .*-R 127\.0\.0\.1:16768:127\.0\.0\.1:6768/)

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
  assert.match(String(await worker.command('peer-bridge.pairCommand')), /orca pair --address ws:\/\/127\.0\.0\.1:16768/)
  await worker.deactivate()
})

test('auto-connect opens the tunnel when the worker starts', async () => {
  const mock = host({ settings: { autoConnect: true } })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('bridge.status')
  assert.equal(mock.callsOf('terminal.create').length, 1)
  await worker.deactivate()
})
