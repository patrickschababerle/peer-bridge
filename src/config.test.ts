import { assert, test } from 'orca/testing'
import { parseConfig } from './config'

const VALID = {
  sshTarget: 'jump.example.com',
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 16768,
  peerPort: 16769,
  workspaceId: '',
  autoConnect: false
}

test('accepts a complete, valid configuration', () => {
  const result = parseConfig(VALID)
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.config.sshTarget, 'jump.example.com')
})

test('accepts user@host and ssh config aliases', () => {
  assert.equal(parseConfig({ ...VALID, sshTarget: 'me@jump.example.com' }).ok, true)
  assert.equal(parseConfig({ ...VALID, sshTarget: 'my_jump-host' }).ok, true)
})

test('requires an SSH target', () => {
  const result = parseConfig({ ...VALID, sshTarget: '  ' })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.errors.join(' '), /SSH host/)
})

test('refuses SSH targets that could inject options or shell code', () => {
  for (const target of ['-oProxyCommand=x', 'host;rm -rf ~', 'host name', "a'b", 'host$(id)', 'a@b@c']) {
    assert.equal(parseConfig({ ...VALID, sshTarget: target }).ok, false, target)
  }
})

test('refuses overlong values', () => {
  assert.equal(parseConfig({ ...VALID, sshTarget: 'a'.repeat(254) }).ok, false)
  assert.equal(parseConfig({ ...VALID, workspaceId: 'w'.repeat(513) }).ok, false)
})

test('refuses ports outside their range', () => {
  assert.equal(parseConfig({ ...VALID, sshPort: 0 }).ok, false)
  assert.equal(parseConfig({ ...VALID, localOrcaPort: 70000 }).ok, false)
  assert.equal(parseConfig({ ...VALID, publishPort: 80 }).ok, false)
  assert.equal(parseConfig({ ...VALID, peerPort: 1.5 }).ok, false)
  assert.equal(parseConfig({ ...VALID, publishPort: '16768' }).ok, false)
})

test('allows switching off one direction with port 0', () => {
  assert.equal(parseConfig({ ...VALID, publishPort: 0 }).ok, true)
  assert.equal(parseConfig({ ...VALID, peerPort: 0 }).ok, true)
})

test('needs at least one direction', () => {
  const result = parseConfig({ ...VALID, publishPort: 0, peerPort: 0 })
  assert.equal(result.ok, false)
})

test('refuses the same port for both directions', () => {
  assert.equal(parseConfig({ ...VALID, peerPort: 16768 }).ok, false)
})

test('refuses a peer port that collides with the local Orca', () => {
  assert.equal(parseConfig({ ...VALID, localOrcaPort: 16769 }).ok, false)
})

test('fills missing optional values with defaults', () => {
  const result = parseConfig({ sshTarget: 'jump' })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.config.sshPort, 22)
    assert.equal(result.config.localOrcaPort, 6768)
    assert.equal(result.config.publishPort, 16768)
    assert.equal(result.config.peerPort, 16769)
    assert.equal(result.config.workspaceId, '')
    assert.equal(result.config.autoConnect, false)
  }
})
