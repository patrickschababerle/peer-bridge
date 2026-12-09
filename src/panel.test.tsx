import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { BridgeSnapshot, PeerView } from './protocol'

const PRIVAT: PeerView = { port: 16770, name: 'MacBook-Privat', online: true, access: null, shared: false }

const OFF: BridgeSnapshot = {
  state: 'off',
  detail: 'Tunnel is not running.',
  configErrors: [],
  sshTarget: 'jump',
  myPort: 16768,
  peersKnown: false,
  peers: [],
  pairingError: null
}
const CONNECTED: BridgeSnapshot = { ...OFF, state: 'connected', detail: 'Connected through jump.', peersKnown: true }
const WITH_PEER: BridgeSnapshot = { ...CONNECTED, peers: [PRIVAT] }

test('shows the state and connects', async () => {
  const host = mockHost({ requests: { 'bridge.status': OFF, 'bridge.connect': CONNECTED } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ role: 'status' })?.text, 'off')
  assert.ok(view.find({ text: 'Connect to see your other computers.' }))
  await view.press({ text: 'Connect' })
  assert.equal(view.find({ role: 'status' })?.text, 'connected')
  assert.ok(view.find({ text: /No other computer is connected yet/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('lists the other computer and shares with one press, no ports or links', async () => {
  const sent: unknown[] = []
  const host = mockHost({
    requests: {
      'bridge.status': WITH_PEER,
      'bridge.share': (input) => {
        sent.push(input)
        return { ...WITH_PEER, peers: [{ ...PRIVAT, shared: true }] }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.summary().some((line) => line.includes('MacBook Privat')) || view.find({ text: /MacBook Privat/ }))
  assert.ok(view.find({ text: 'online' }))
  assert.ok(view.find({ text: 'You cannot open it yet.' }))
  await view.press({ text: 'Share this Orca with MacBook Privat' })
  assert.deepEqual(sent, [{ port: 16770 }])
  assert.ok(view.find({ text: 'It can open this Orca.' }))
  assert.ok(view.find({ text: 'Share again with MacBook Privat' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows access the other computer granted', async () => {
  const host = mockHost({ requests: { 'bridge.status': { ...WITH_PEER, peers: [{ ...PRIVAT, access: 'peer-MacBook-Privat' }] } } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /Remote Orca Servers → peer-MacBook-Privat/ }))
  await view.unmount()
})

test('cannot share with a computer that is offline', async () => {
  const host = mockHost({ requests: { 'bridge.status': { ...WITH_PEER, peers: [{ ...PRIVAT, online: false }] } } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'offline' }))
  await assert.rejects(view.press({ text: 'Share this Orca with MacBook Privat' }), /disabled/)
  await view.unmount()
})

test('follows what the worker posts', async () => {
  const host = mockHost({ requests: { 'bridge.status': OFF } })
  const view = await mount(panel, { host })
  await view.post('bridge.changed', { ...OFF, state: 'error', detail: 'Permission denied (publickey).' })
  assert.equal(view.find({ role: 'status' })?.text, 'error')
  assert.ok(view.find({ text: /Permission denied/ }))
  await view.post('bridge.changed', { ...WITH_PEER, pairingError: 'Could not add the other computer: nope' })
  assert.ok(view.find({ text: /Could not add the other computer/ }))
  await view.unmount()
})

test('asks for settings before anything else', async () => {
  const unset: BridgeSnapshot = { ...OFF, configErrors: ['Set the SSH host.'], sshTarget: null }
  const host = mockHost({ requests: { 'bridge.status': unset } })
  const view = await mount(panel, { host })
  assert.ok(view.summary().some((line) => /Finish the settings first/.test(line)))
  assert.equal(view.find({ text: /other computers/ }), null)
  await view.unmount()
})

test('shows a failed request', async () => {
  const host = mockHost({
    requests: {
      'bridge.status': WITH_PEER,
      'bridge.share': () => {
        throw hostError('action_failed', 'That computer did not pick up the link.')
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Share this Orca with MacBook Privat' })
  assert.ok(view.find({ text: /did not pick up/ }))
  await view.unmount()
})
