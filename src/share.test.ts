import { assert, test } from 'orca/testing'
import type { BridgeConfig } from './config'
import {
  OFFER_MARKER,
  parseOffer,
  parsePresence,
  parseShareOutput,
  PEER_MARKER,
  remoteCommand,
  remoteScript,
  SHARE_MARKER,
  shareCommand
} from './share'

const CONFIG: BridgeConfig = {
  sshTarget: 'jump.example.com',
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 16768,
  peerPort: 16769,
  workspaceId: '',
  autoConnect: false
}

const LINK = `orca://pair?code=${'eyJ2IjoyfQ'.repeat(12)}`

test('the remote command carries only base64, no quotes or $', () => {
  const command = remoteCommand(CONFIG)
  assert.match(command, /^echo [A-Za-z0-9+/=]+ \| base64 -d \| sh$/)
  assert.equal(atob(command.split(' ')[1]), remoteScript(CONFIG))
})

test('the mailbox is this computer\'s publish port, presence watches the peer port', () => {
  const script = remoteScript(CONFIG)
  assert.match(script, /\.peer-bridge\/inbox-16768"/)
  assert.match(script, /127\\.0\\.0\\.1:16769 /)
  assert.ok(!remoteScript({ ...CONFIG, publishPort: 0 }).includes('mkfifo'))
  assert.ok(!remoteScript({ ...CONFIG, peerPort: 0 }).includes('ss -ltnH'))
})

test('share writes into the other computer\'s mailbox, never into a plain file', () => {
  const command = shareCommand({ ...CONFIG, sshPort: 2222 })
  assert.match(command, /orca pair --address ws:\/\/127\.0\.0\.1:16768 --json/)
  assert.match(command, /ssh -a -x -o BatchMode=yes -o ConnectTimeout=10 -p 2222 -- jump\.example\.com "test -p \.peer-bridge\/inbox-16769 && timeout 15 dd of=\.peer-bridge\/inbox-16769 status=none"/)
  assert.ok(!command.includes(SHARE_MARKER), 'echoed command never matches the marker')
})

test('share result', () => {
  assert.deepEqual(parseShareOutput([`$ ${shareCommand(CONFIG)}`, `${SHARE_MARKER} OK`, `${SHARE_MARKER} END`]), { ok: true })
  assert.match((parseShareOutput([`${SHARE_MARKER} ERR offline`, `${SHARE_MARKER} END`]) as { error: string }).error, /not connected/)
  assert.match((parseShareOutput([`${SHARE_MARKER} ERR timeout`, `${SHARE_MARKER} END`]) as { error: string }).error, /did not pick up/)
  assert.match((parseShareOutput([`${SHARE_MARKER} ERR ssh 255`, `${SHARE_MARKER} END`]) as { error: string }).error, /exit 255/)
  assert.deepEqual(parseShareOutput([`${SHARE_MARKER} ERR "message": "Orca is not running"`, `${SHARE_MARKER} END`]), {
    ok: false,
    error: 'Orca is not running'
  })
})

test('presence: newest line wins', () => {
  assert.equal(parsePresence(['x']), 'unknown')
  assert.equal(parsePresence([`${PEER_MARKER} offline`, `${PEER_MARKER} online\r`]), 'online')
  assert.equal(parsePresence([`${PEER_MARKER} online`, `${PEER_MARKER} offline`]), 'offline')
})

test('offer: joins the newest complete link, ignores broken ones', () => {
  const chunks = (LINK.match(/.{1,40}/g) ?? []).map((chunk) => `${OFFER_MARKER} L ${chunk}\r`)
  assert.equal(parseOffer([...chunks, `${OFFER_MARKER} END`, `${PEER_MARKER} online`]), LINK)
  assert.equal(parseOffer(chunks), null, 'incomplete')
  assert.equal(parseOffer([`${OFFER_MARKER} L orca://pair?code=a b`, `${OFFER_MARKER} END`]), null)
})
