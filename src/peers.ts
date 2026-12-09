// The other computers this one knows, kept in the plugin's own storage (never on the SSH host):
// their port and name as the SSH host listed them, and the pairing state in both directions.
// Pure functions only.
import type { PeerView } from './protocol'
import type { PeerInfo } from './share'

export interface KnownPeer {
  readonly port: number
  readonly name: string
  /** Name under Settings → Remote Orca Servers once it shared with this computer. */
  readonly access: string | null
  /** True once this computer shared its Orca with it. */
  readonly shared: boolean
}

export type PeerBook = Readonly<Record<string, KnownPeer>>

/** Automatic ports: one per computer, picked once, unprivileged and away from common services. */
export const AUTO_PORT_MIN = 17000
export const AUTO_PORT_SPAN = 2000
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,40}$/

export function pickPort(random: number, avoid: readonly number[] = []): number {
  for (let step = 0; step < AUTO_PORT_SPAN; step++) {
    const port = AUTO_PORT_MIN + ((Math.floor(random * AUTO_PORT_SPAN) + step) % AUTO_PORT_SPAN)
    if (!avoid.includes(port)) return port
  }
  return AUTO_PORT_MIN
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535
}

/** Storage is data from an earlier version or a crash: keep only well-formed entries. */
export function readBook(raw: unknown): PeerBook {
  if (typeof raw !== 'object' || raw === null) return {}
  const entries = Object.values(raw as Record<string, unknown>).flatMap((value): KnownPeer[] => {
    const peer = value as Partial<KnownPeer> | null
    if (!peer || !isPort(peer.port) || typeof peer.name !== 'string' || !NAME_PATTERN.test(peer.name)) return []
    return [{
      port: peer.port,
      name: peer.name,
      access: typeof peer.access === 'string' ? peer.access : null,
      shared: peer.shared === true
    }]
  })
  return Object.fromEntries(entries.map((peer) => [String(peer.port), peer]))
}

/** Adds computers seen for the first time and follows renames; never forgets one. */
export function mergeOnline(book: PeerBook, online: readonly PeerInfo[]): PeerBook {
  const next = { ...book }
  for (const peer of online) {
    const known = next[String(peer.port)]
    next[String(peer.port)] = known
      ? { ...known, name: peer.name }
      : { port: peer.port, name: peer.name, access: null, shared: false }
  }
  return next
}

export function updatePeer(book: PeerBook, port: number, patch: Partial<Omit<KnownPeer, 'port'>>): PeerBook {
  const known = book[String(port)]
  return known ? { ...book, [String(port)]: { ...known, ...patch } } : book
}

export function bookPorts(book: PeerBook): number[] {
  return Object.values(book).map((peer) => peer.port).sort((a, b) => a - b)
}

/** The tunnel forwards a fixed set of ports; a newly seen computer needs a reconnect. */
export function missingForwards(book: PeerBook, forwarded: readonly number[]): number[] {
  return bookPorts(book).filter((port) => !forwarded.includes(port))
}

export function toViews(book: PeerBook, online: readonly PeerInfo[] | null): PeerView[] {
  const up = new Set((online ?? []).map((peer) => peer.port))
  return Object.values(book)
    .map((peer) => ({ ...peer, online: up.has(peer.port) }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
}
