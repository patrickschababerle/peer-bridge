import { assert, test } from 'orca/testing'
import {
  ADD_MARKER,
  addPeerCommand,
  checkPastedLink,
  createLinkCommand,
  isDone,
  LINK_MARKER,
  parseAddOutput,
  parseLinkOutput,
  peerName
} from './pairing'

function linkFor(endpoint: string): string {
  const json = JSON.stringify({ v: 2, endpoint, deviceId: 'd-1', token: 'x'.repeat(300) })
  const code = btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `orca://pair?code=${code}`
}

const PEER_LINK = linkFor('ws://127.0.0.1:16769')

test('the echoed command line never contains a marker', () => {
  assert.ok(!createLinkCommand(16768).includes(LINK_MARKER))
  assert.ok(!addPeerCommand(PEER_LINK, 16769).includes(ADD_MARKER))
})

test('joins the chunked link and ignores the echoed command', () => {
  const chunks = PEER_LINK.match(/.{1,40}/g) ?? []
  const lines = [
    `$ ${createLinkCommand(16768)}`,
    ...chunks.map((chunk) => `${LINK_MARKER} L ${chunk}`),
    `${LINK_MARKER} END`
  ]
  assert.ok(isDone(lines, LINK_MARKER))
  assert.deepEqual(parseLinkOutput(lines), { ok: true, link: PEER_LINK })
})

test('reports the CLI error when no link came back', () => {
  const lines = [`${LINK_MARKER} ERR "message": "Orca is not running"`, `${LINK_MARKER} END`]
  assert.deepEqual(parseLinkOutput(lines), { ok: false, error: 'Orca is not running' })
  assert.equal(isDone(['still running'], LINK_MARKER), false)
})

test('accepts only a link that dials the other computer through the tunnel', () => {
  assert.deepEqual(checkPastedLink(`  ${PEER_LINK}\n`, 16769, 16768), { ok: true, link: PEER_LINK })
  assert.equal(checkPastedLink('', 16769, 16768).ok, false)
  assert.equal(checkPastedLink(`${PEER_LINK}"; rm -rf ~`, 16769, 16768).ok, false)
  assert.equal(checkPastedLink(`${PEER_LINK}$(id)`, 16769, 16768).ok, false)
  assert.equal(checkPastedLink('orca://pair?code=!!!', 16769, 16768).ok, false)
  assert.equal(checkPastedLink(`orca://pair?code=${'A'.repeat(5000)}`, 16769, 16768).ok, false)

  const own = checkPastedLink(linkFor('ws://127.0.0.1:16768'), 16769, 16768)
  assert.equal(own.ok, false)
  assert.match(own.ok ? '' : own.error, /own link/)

  const lan = checkPastedLink(linkFor('ws://192.168.1.20:6768'), 16769, 16768)
  assert.equal(lan.ok, false)
  assert.match(lan.ok ? '' : lan.error, /192\.168\.1\.20/)
})

test('add result: OK marker, else the CLI message', () => {
  assert.deepEqual(parseAddOutput([`${ADD_MARKER} OK`, `${ADD_MARKER} END`]), { ok: true })
  assert.deepEqual(parseAddOutput([`${ADD_MARKER} ERR "message": "Could not reach the server"`, `${ADD_MARKER} END`]), {
    ok: false,
    error: 'Could not reach the server'
  })
  assert.equal(peerName(16769), 'peer-bridge-16769')
})
