import { assert, test } from 'orca/testing'
import type { BridgeConfig } from './config'
import {
  OFFER_MARKER,
  parseOffer,
  parsePeers,
  parseShareOutput,
  PEERS_MARKER,
  remoteCommand,
  remoteScript,
  sendScript,
  SHARE_MARKER,
  shareCommand
} from './share'

const CONFIG: BridgeConfig = {
  sshTarget: 'jump.example.com',
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 0,
  workspaceId: '',
  autoConnect: false,
  computerName: ''
}

const LINK = `orca://pair?code=${'eyJ2IjoyfQ'.repeat(12)}`

test('the remote command carries only base64 and the local name variable', () => {
  const command = remoteCommand(17123)
  assert.match(command, /^echo [A-Za-z0-9+/=]+ \| base64 -d \| sh -s \$n$/)
  assert.equal(atob(command.split(' ')[1]), remoteScript(17123))
})

test('the SSH host keeps one mailbox per computer, named by port and name', () => {
  const script = remoteScript(17123)
  assert.match(script, /me=17123/)
  assert.match(script, /f="\$D\/\$me\.\$n"; mkfifo/)
  assert.match(script, /rm -f "\$D\/\$me"\.\*/, 'clears its own stale mailbox')
  assert.match(script, /trap .*rm -f "\$f"/)
})

test('share sends the link on stdin into the other computer\'s mailbox', () => {
  const command = shareCommand({ ...CONFIG, sshPort: 2222 }, 17123, 16770)
  assert.match(command, /orca pair --address ws:\/\/127\.0\.0\.1:17123 --json/)
  assert.match(command, /ssh -a -x -o BatchMode=yes -o ConnectTimeout=10 -p 2222 -- jump\.example\.com "sh -c \\"\\\$\(echo [A-Za-z0-9+/=]+ \| base64 -d\)\\""/)
  assert.equal(command.slice(7, -1).includes("'"), false)
  assert.ok(!command.includes(SHARE_MARKER), 'echoed command never matches the marker')
  assert.match(sendScript(16770), /\.peer-bridge\/16770"\.\*; do/)
  assert.match(sendScript(16770), /\[ -p "\$f" \] && exec timeout 15 dd of="\$f"/)
})

test('share result', () => {
  assert.deepEqual(parseShareOutput([`${SHARE_MARKER} OK`, `${SHARE_MARKER} END`]), { ok: true })
  assert.match((parseShareOutput([`${SHARE_MARKER} ERR offline`, `${SHARE_MARKER} END`]) as { error: string }).error, /not connected/)
  assert.match((parseShareOutput([`${SHARE_MARKER} ERR timeout`, `${SHARE_MARKER} END`]) as { error: string }).error, /did not pick up/)
  assert.match((parseShareOutput([`${SHARE_MARKER} ERR ssh 255`, `${SHARE_MARKER} END`]) as { error: string }).error, /exit 255/)
  assert.deepEqual(parseShareOutput([`${SHARE_MARKER} ERR "message": "Orca is not running"`, `${SHARE_MARKER} END`]), {
    ok: false,
    error: 'Orca is not running'
  })
})

test('computers online: the newest complete list wins, bad entries are dropped', () => {
  assert.equal(parsePeers(['x'], 17123), null)
  const lines = [
    `${PEERS_MARKER} BEGIN`,
    `${PEERS_MARKER} P 16770 Old-Name`,
    `${PEERS_MARKER} END`,
    `${PEERS_MARKER} BEGIN\r`,
    `${PEERS_MARKER} P 16770 MacBook-Privat\r`,
    `${PEERS_MARKER} P 17123 Myself`,
    `${PEERS_MARKER} P 80 Low-Port`,
    `${PEERS_MARKER} P 17500 bad;name`,
    `${PEERS_MARKER} END\r`
  ]
  assert.deepEqual(parsePeers(lines, 17123), [{ port: 16770, name: 'MacBook-Privat' }])
  assert.deepEqual(parsePeers([`${PEERS_MARKER} BEGIN`, `${PEERS_MARKER} END`], 17123), [])
  assert.equal(parsePeers([`${PEERS_MARKER} BEGIN`, `${PEERS_MARKER} P 16770 A`], 17123), null, 'incomplete list')
})

test('offer: joins the newest complete link, ignores broken ones', () => {
  const chunks = (LINK.match(/.{1,40}/g) ?? []).map((chunk) => `${OFFER_MARKER} L ${chunk}\r`)
  assert.equal(parseOffer([...chunks, `${OFFER_MARKER} END`, `${PEERS_MARKER} BEGIN`]), LINK)
  assert.equal(parseOffer(chunks), null, 'incomplete')
  assert.equal(parseOffer([`${OFFER_MARKER} L orca://pair?code=a b`, `${OFFER_MARKER} END`]), null)
})
