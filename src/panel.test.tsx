import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { BridgeSnapshot } from './protocol'

const OFF: BridgeSnapshot = {
  state: 'off',
  detail: 'Tunnel is not running.',
  configErrors: [],
  sshTarget: 'jump',
  publishPort: 16768,
  peerPort: 16769,
  pairCommand: 'orca pair --address ws://127.0.0.1:16768',
  peerUrl: 'ws://127.0.0.1:16769',
  canShare: false,
  peer: 'unknown',
  access: null,
  shared: false,
  pairingError: null
}
const CONNECTED: BridgeSnapshot = { ...OFF, state: 'connected', detail: 'Connected through jump.' }

test('shows the state and connects', async () => {
  const host = mockHost({ requests: { 'bridge.status': OFF, 'bridge.connect': CONNECTED } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ role: 'status' })?.text, 'off')
  assert.ok(view.find({ text: 'Create link for the other computer' }))

  await view.press({ text: 'Connect' })
  assert.equal(view.find({ role: 'status' })?.text, 'connected')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('follows what the worker posts', async () => {
  const host = mockHost({ requests: { 'bridge.status': OFF } })
  const view = await mount(panel, { host })
  await view.post('bridge.changed', { ...OFF, state: 'error', detail: 'Permission denied (publickey).' })
  assert.equal(view.find({ role: 'status' })?.text, 'error')
  assert.ok(view.find({ text: /Permission denied/ }))
  await view.unmount()
})

test('asks for settings before anything else', async () => {
  const unset: BridgeSnapshot = { ...OFF, configErrors: ['Set the SSH host.'], sshTarget: null, pairCommand: null, peerUrl: null }
  const host = mockHost({ requests: { 'bridge.status': unset } })
  const view = await mount(panel, { host })
  assert.ok(view.summary().some((line) => /Finish the settings first/.test(line)))
  assert.equal(view.find({ text: /Create link/ }), null)
  await view.unmount()
})

test('shows a failed request', async () => {
  const host = mockHost({
    requests: {
      'bridge.status': OFF,
      'bridge.connect': () => {
        throw hostError('action_failed', 'Open a workspace first')
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Connect' })
  assert.ok(view.find({ text: /Open a workspace first/ }))
  await view.unmount()
})

const LINK = 'orca://pair?code=abc'

test('creates a link to copy, without a terminal by hand', async () => {
  const host = mockHost({ requests: { 'bridge.status': OFF, 'bridge.createLink': { link: LINK } } })
  const view = await mount(panel, { host })
  await view.press({ text: 'Create link for the other computer' })
  assert.ok(view.find({ text: LINK }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('adds the other computer from a pasted link once connected', async () => {
  const sent: unknown[] = []
  const host = mockHost({
    requests: {
      'bridge.status': CONNECTED,
      'bridge.addPeer': (input) => {
        sent.push(input)
        return { name: 'peer-bridge-16769' }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.type({ label: 'Add the other computer' }, LINK)
  await view.press({ text: 'Add' })
  assert.deepEqual(sent, [{ link: LINK }])
  assert.ok(view.summary().some((line) => /Paired/.test(line)))
  assert.ok(view.find({ text: /peer-bridge-16769/ }))
  await view.unmount()
})

test('shows why pairing failed', async () => {
  const host = mockHost({
    requests: {
      'bridge.status': CONNECTED,
      'bridge.addPeer': () => {
        throw hostError('action_failed', "That is this computer's own link.")
      }
    }
  })
  const view = await mount(panel, { host })
  await view.type({ label: 'Add the other computer' }, LINK, { submit: true })
  assert.ok(view.find({ text: /own link/ }))
  await view.unmount()
})

const SHARING: BridgeSnapshot = { ...CONNECTED, canShare: true, peer: 'online' }

test('shows the other computer and shares with one press', async () => {
  const host = mockHost({
    requests: {
      'bridge.status': SHARING,
      'bridge.share': { ...SHARING, shared: true }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'online' }))
  assert.ok(view.find({ text: /You cannot open it yet/ }))
  assert.equal(view.find({ text: /Add the other computer/ }), null, 'no link pasting')
  await view.press({ text: 'Share this Orca' })
  assert.ok(view.find({ text: 'It can open this Orca.' }))
  assert.ok(view.find({ text: 'Share this Orca again' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows access the other computer granted', async () => {
  const host = mockHost({ requests: { 'bridge.status': { ...SHARING, access: 'peer-bridge-16769' } } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /Remote Orca Servers → peer-bridge-16769/ }))
  await view.unmount()
})

test('cannot share while the other computer is offline', async () => {
  const host = mockHost({ requests: { 'bridge.status': { ...SHARING, peer: 'offline' } } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /Start Peer Bridge on the other computer/ }))
  await assert.rejects(view.press({ text: 'Share this Orca' }), /disabled/)
  await view.unmount()
})
