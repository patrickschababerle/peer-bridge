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
  peerUrl: 'ws://127.0.0.1:16769'
}
const CONNECTED: BridgeSnapshot = { ...OFF, state: 'connected', detail: 'Connected through jump.' }

test('shows the state and connects', async () => {
  const host = mockHost({ requests: { 'bridge.status': OFF, 'bridge.connect': CONNECTED } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ role: 'status' })?.text, 'off')
  assert.ok(view.find({ text: 'orca pair --address ws://127.0.0.1:16768' }))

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
  assert.equal(view.find({ text: /orca pair/ }), null)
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
