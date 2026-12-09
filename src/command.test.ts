import { assert, test } from 'orca/testing'
import { sshArgs, tunnelCommand } from './command'
import type { BridgeConfig } from './config'

const CONFIG: BridgeConfig = {
  sshTarget: 'jump.example.com',
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 0,
  workspaceId: '',
  autoConnect: false,
  computerName: ''
}

test('publishes this Orca at its own port and forwards each known computer', () => {
  const args = sshArgs(CONFIG, 17123, [17500, 16770, 17500])
  assert.ok(args.includes('-tt'))
  assert.deepEqual(args.slice(args.indexOf('-R'), args.indexOf('-R') + 2), ['-R', '127.0.0.1:17123:127.0.0.1:6768'])
  const forwards = args.flatMap((arg, i) => (arg === '-L' ? [args[i + 1]] : []))
  assert.deepEqual(forwards, ['127.0.0.1:16770:127.0.0.1:16770', '127.0.0.1:17500:127.0.0.1:17500'])
  assert.deepEqual(args.slice(-2), ['--', 'jump.example.com'])
})

test('never forwards its own port or the local Orca port', () => {
  const args = sshArgs(CONFIG, 17123, [17123, 6768])
  assert.equal(args.includes('-L'), false)
})

test('fails fast instead of prompting or hanging, without agent or X11', () => {
  const args = sshArgs(CONFIG, 17123, []).join(' ')
  for (const option of ['BatchMode=yes', 'ExitOnForwardFailure=yes', 'ServerAliveInterval=30', '-a', '-x']) {
    assert.ok(args.includes(option), option)
  }
})

test('passes a non-default SSH port', () => {
  const args = sshArgs({ ...CONFIG, sshPort: 2222 }, 17123, [])
  assert.deepEqual(args.slice(args.indexOf('-p'), args.indexOf('-p') + 2), ['-p', '2222'])
})

test('the loop reconnects, sends the computer name and runs the coordination script', () => {
  const command = tunnelCommand(CONFIG, 17123, [16770])
  assert.match(command, /^sh -c '.*'$/)
  assert.match(command, /while :; do/)
  assert.match(command, /ssh -tt .* -- jump\.example\.com "echo [A-Za-z0-9+/=]+ \| base64 -d \| sh -s \$n"/)
  assert.match(command, /scutil --get ComputerName/)
  assert.equal(command.slice(7, -1).includes("'"), false, 'no single quote inside the sh -c argument')
})

test('only one tunnel loop per port runs on a machine', () => {
  const command = tunnelCommand(CONFIG, 17123, [])
  assert.match(command, /peer-bridge-17123\.pid/)
  assert.match(command, /kill -0/)
  assert.ok(!command.includes('[peer-bridge] already running'), 'the echoed command never matches the marker')
  assert.ok(!command.includes('[peer-bridge] connecting'))
})

test('a computer name from the settings replaces the Mac name', () => {
  const command = tunnelCommand({ ...CONFIG, computerName: 'MacBook-Work' }, 17123, [])
  assert.match(command, /n=MacBook-Work;/)
  assert.ok(!command.includes('scutil'))
})
