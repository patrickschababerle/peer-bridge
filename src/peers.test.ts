import { assert, test } from 'orca/testing'
import { AUTO_PORT_MIN, AUTO_PORT_SPAN, bookPorts, mergeOnline, missingForwards, pickPort, readBook, toViews, updatePeer } from './peers'

test('picks an automatic port in its range, avoiding the given ones', () => {
  assert.equal(pickPort(0), AUTO_PORT_MIN)
  assert.ok(pickPort(0.9999) < AUTO_PORT_MIN + AUTO_PORT_SPAN)
  assert.equal(pickPort(0, [AUTO_PORT_MIN]), AUTO_PORT_MIN + 1)
})

test('reads only well-formed entries from storage', () => {
  const book = readBook({
    '16770': { port: 16770, name: 'MacBook-Privat', access: 'peer-MacBook-Privat', shared: true },
    '1': { port: 1, name: 'x' },
    bad: { port: 17000, name: 'a b' },
    nope: null
  })
  assert.deepEqual(Object.keys(book), ['16770'])
  assert.deepEqual(readBook('garbage'), {})
})

test('learns new computers, follows renames, never forgets one', () => {
  const first = mergeOnline({}, [{ port: 16770, name: 'Old' }])
  const second = mergeOnline(updatePeer(first, 16770, { shared: true }), [{ port: 16770, name: 'New' }, { port: 17500, name: 'Mini' }])
  assert.deepEqual(second['16770'], { port: 16770, name: 'New', access: null, shared: true })
  assert.deepEqual(bookPorts(mergeOnline(second, [])), [16770, 17500])
})

test('a computer the tunnel does not forward yet needs a reconnect', () => {
  const book = mergeOnline({}, [{ port: 16770, name: 'A' }, { port: 17500, name: 'B' }])
  assert.deepEqual(missingForwards(book, [16770]), [17500])
  assert.deepEqual(missingForwards(book, [16770, 17500]), [])
})

test('views: online computers first', () => {
  const book = mergeOnline({}, [{ port: 16770, name: 'Zeta' }, { port: 17500, name: 'Alpha' }])
  const views = toViews(book, [{ port: 16770, name: 'Zeta' }])
  assert.deepEqual(views.map((view) => [view.name, view.online]), [['Zeta', true], ['Alpha', false]])
  assert.equal(toViews(book, null).every((view) => !view.online), true)
})
