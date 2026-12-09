import { assert, test } from 'orca/testing'
import { ADD_MARKER, addPeerCommand, checkLink, isDone, parseAddOutput, peerName } from './pairing'

function linkFor(endpoint: string): string {
  const json = JSON.stringify({ v: 2, endpoint, deviceId: 'd-1', token: 'x'.repeat(300) })
  const code = btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `orca://pair?code=${code}`
}

const PEER_LINK = linkFor('ws://127.0.0.1:16770')

test('accepts a link that dials a connected computer through the tunnel', () => {
  assert.deepEqual(checkLink(`  ${PEER_LINK}\n`, [16770, 17500], 16768), { ok: true, link: PEER_LINK, port: 16770 })
})

test('refuses anything that is not exactly a pairing link', () => {
  for (const bad of ['', `${PEER_LINK}"; rm -rf ~`, `${PEER_LINK}$(id)`, 'orca://pair?code=!!!', `orca://pair?code=${'A'.repeat(5000)}`]) {
    assert.equal(checkLink(bad, [16770], 16768).ok, false, bad.slice(0, 40))
  }
})

test('refuses its own link and links to computers that are not connected', () => {
  const own = checkLink(linkFor('ws://127.0.0.1:16768'), [16770], 16768)
  assert.match(own.ok ? '' : own.error, /own link/)
  const stranger = checkLink(PEER_LINK, [17500], 16768)
  assert.match(stranger.ok ? '' : stranger.error, /none of your connected computers/)
  const lan = checkLink(linkFor('ws://192.168.1.20:6768'), [16770], 16768)
  assert.equal(lan.ok, false)
})

test('saves the computer under its name, replacing an earlier pairing', () => {
  const command = addPeerCommand(PEER_LINK, 'MacBook-Privat')
  assert.match(command, /orca environment rm --environment peer-MacBook-Privat/)
  assert.match(command, /orca environment add --name peer-MacBook-Privat --pairing-code "orca:\/\/pair\?code=/)
  assert.ok(!command.includes(ADD_MARKER), 'the echoed command never matches the marker')
  assert.equal(peerName('bad name;'), 'peer-computer')
})

test('add result: OK marker, else the CLI message', () => {
  assert.ok(isDone([`${ADD_MARKER} END`], ADD_MARKER))
  assert.deepEqual(parseAddOutput([`${ADD_MARKER} OK`, `${ADD_MARKER} END`]), { ok: true })
  assert.deepEqual(parseAddOutput([`${ADD_MARKER} ERR "message": "Could not reach the server"`, `${ADD_MARKER} END`]), {
    ok: false,
    error: 'Could not reach the server'
  })
})
