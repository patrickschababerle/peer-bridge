import { assert, test } from 'orca/testing'
import { pairCommand, peerUrl, sshArgs, tunnelCommand } from './command'
import type { BridgeConfig } from './config'

const CONFIG: BridgeConfig = {
  sshTarget: 'jump.example.com',
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 16768,
  peerPort: 16769,
  workspaceId: '',
  autoConnect: false
}

test('publishes this Orca and pulls in the peer, both on loopback only', () => {
  const args = sshArgs(CONFIG)
  assert.ok(args.includes('-tt'))
  assert.deepEqual(args.slice(args.indexOf('-R'), args.indexOf('-R') + 2), ['-R', '127.0.0.1:16768:127.0.0.1:6768'])
  assert.deepEqual(args.slice(args.indexOf('-L'), args.indexOf('-L') + 2), ['-L', '127.0.0.1:16769:127.0.0.1:16769'])
  assert.deepEqual(args.slice(-2), ['--', 'jump.example.com'])
})

test('fails fast instead of prompting or hanging', () => {
  const args = sshArgs(CONFIG).join(' ')
  assert.match(args, /BatchMode=yes/)
  assert.match(args, /ExitOnForwardFailure=yes/)
  assert.match(args, /ServerAliveInterval=\d+/)
  assert.match(args, /LogLevel=VERBOSE/)
})

test('turns off agent and X11 forwarding whatever ~/.ssh/config says', () => {
  const args = sshArgs(CONFIG)
  assert.ok(args.includes('-a'))
  assert.ok(args.includes('-x'))
})

test('leaves out a direction that is switched off', () => {
  assert.equal(sshArgs({ ...CONFIG, publishPort: 0 }).includes('-R'), false)
  assert.equal(sshArgs({ ...CONFIG, peerPort: 0 }).includes('-L'), false)
})

test('passes a non-default SSH port', () => {
  const args = sshArgs({ ...CONFIG, sshPort: 2222 })
  assert.deepEqual(args.slice(args.indexOf('-p'), args.indexOf('-p') + 2), ['-p', '2222'])
  assert.equal(sshArgs(CONFIG).includes('-p'), false)
})

test('wraps ssh in a POSIX reconnect loop that works from any login shell', () => {
  const command = tunnelCommand(CONFIG)
  assert.match(command, /^sh -c '/)
  assert.match(command, /while :; do/)
  assert.match(command, /sleep \d+; done'$/)
  assert.match(command, /ssh -tt /)
})

test('the echoed command line never looks like a status marker', () => {
  const command = tunnelCommand(CONFIG)
  assert.equal(command.includes('[peer-bridge]'), false)
})

test('builds the pairing command and the peer address', () => {
  assert.equal(pairCommand(CONFIG), 'orca pair --address ws://127.0.0.1:16768')
  assert.equal(pairCommand({ ...CONFIG, publishPort: 0 }), null)
  assert.equal(peerUrl(CONFIG), 'ws://127.0.0.1:16769')
  assert.equal(peerUrl({ ...CONFIG, peerPort: 0 }), null)
})

test('only one tunnel loop per port pair runs on a machine', () => {
  const command = tunnelCommand(CONFIG)
  assert.match(command, /peer-bridge-16768-16769\.pid/)
  assert.match(command, /kill -0/)
  assert.ok(!command.includes('[peer-bridge] already running'), 'the echoed command never matches the marker')
})
