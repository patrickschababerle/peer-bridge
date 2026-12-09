// Runs the tunnel in an Orca terminal (`ssh` is the only program used), learns the other
// computers from the SSH host, pairs with them on Share and keeps the status bar item and open
// panels up to date. Terminal id, this computer's port and the known computers survive worker
// restarts in the plugin's own storage.
import type { OrcaWorkerApi } from 'orca/worker'
import { tunnelCommand } from './command'
import { parseConfig, type BridgeConfig, type ConfigResult } from './config'
import { ADD_MARKER, addPeerCommand, checkLink, parseAddOutput, peerName } from './pairing'
import { bookPorts, mergeOnline, missingForwards, pickPort, readBook, toViews, updatePeer, type PeerBook } from './peers'
import type { BridgeSnapshot } from './protocol'
import { runOnce } from './runner'
import { parseOffer, parsePeers, parseShareOutput, SHARE_MARKER, shareCommand, type PeerInfo } from './share'
import { OFF, parseStatus, type TunnelState, type TunnelStatus } from './status'

const TERMINAL_KEY = 'terminalId'
const PORT_KEY = 'myPort'
const FORWARDED_KEY = 'forwarded'
const BOOK_KEY = 'peers'
const HANDLED_OFFER_KEY = 'handledOffer'
const ERROR_KEY = 'pairingError'
const STATUS_ITEM = 'bridge'
const TUNNEL_TITLE = 'Peer Bridge tunnel'
const POLL_MS = 3000
const READ_LINES = 200

const TONES: Record<TunnelState, 'neutral' | 'accent' | 'success' | 'danger'> = {
  off: 'neutral',
  connecting: 'accent',
  connected: 'success',
  error: 'danger'
}

interface Tunnel {
  readonly status: TunnelStatus
  /** null until the SSH host sent its first list of computers. */
  readonly online: readonly PeerInfo[] | null
  readonly offer: string | null
}

const NO_TUNNEL: Tunnel = { status: OFF, online: null, offer: null }
const BUSY: TunnelStatus = { state: 'connecting', detail: 'Orca is busy; checking the tunnel again shortly.' }

let poller: ReturnType<typeof setInterval> | null = null
let lastPublished = ''
let lastTunnel: Tunnel | null = null
let pairingBusy = false
let reconnecting = false

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function loadConfig(orca: OrcaWorkerApi): Promise<ConfigResult> {
  return parseConfig(await orca.settings.get())
}

/** The port from the settings, else the one picked automatically for this computer. */
async function myPort(orca: OrcaWorkerApi, config: BridgeConfig): Promise<number> {
  if (config.publishPort !== 0) return config.publishPort
  const stored = await orca.storage.get(PORT_KEY)
  if (typeof stored === 'number' && Number.isInteger(stored)) return stored
  const picked = pickPort(Math.random(), [config.localOrcaPort])
  await orca.storage.set(PORT_KEY, picked)
  return picked
}

async function readStore<T>(orca: OrcaWorkerApi, key: string, read: (raw: unknown) => T): Promise<T> {
  return read(await orca.storage.get(key))
}

const readBookFrom = (orca: OrcaWorkerApi): Promise<PeerBook> => readStore(orca, BOOK_KEY, readBook)
const readForwarded = (orca: OrcaWorkerApi): Promise<number[]> =>
  readStore(orca, FORWARDED_KEY, (raw) => (Array.isArray(raw) ? raw.filter((port): port is number => typeof port === 'number') : []))

/** Storage takes plain JSON; the book is plain data, so a round trip types it as such. */
function saveBook(orca: OrcaWorkerApi, book: PeerBook): Promise<void> {
  return orca.storage.set(BOOK_KEY, JSON.parse(JSON.stringify(book)))
}

async function storedTerminal(orca: OrcaWorkerApi): Promise<string | null> {
  const value = await orca.storage.get(TERMINAL_KEY)
  return typeof value === 'string' && value !== '' ? value : null
}

/** Orca busy or restarting: the terminal is most likely still there, so keep it. */
function isTransient(error: unknown): boolean {
  const { code, retryable } = (error ?? {}) as { code?: unknown; retryable?: unknown }
  return retryable === true || code === 'runtime_unavailable'
}

/** null when the terminal is gone (closed by hand, Orca restarted, plugin reloaded). */
async function readTunnel(orca: OrcaWorkerApi, terminalId: string, port: number): Promise<Tunnel | null> {
  try {
    const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: READ_LINES })
    const status = parseStatus(lines)
    lastTunnel = { status, online: status.state === 'connected' ? parsePeers(lines, port) : null, offer: parseOffer(lines) }
    return lastTunnel
  } catch (error: unknown) {
    if (isTransient(error)) {
      orca.log(`tunnel terminal ${terminalId} not readable right now: ${errorMessage(error)}`)
      return { ...(lastTunnel ?? NO_TUNNEL), status: lastTunnel?.status ?? BUSY, offer: null }
    }
    orca.log(`tunnel terminal ${terminalId} is gone: ${errorMessage(error)}`)
    lastTunnel = null
    return null
  }
}

async function currentTunnel(orca: OrcaWorkerApi, port: number): Promise<Tunnel> {
  const terminalId = await storedTerminal(orca)
  if (terminalId === null) return NO_TUNNEL
  const tunnel = await readTunnel(orca, terminalId, port)
  if (tunnel !== null) return tunnel
  await orca.storage.delete(TERMINAL_KEY)
  return NO_TUNNEL
}

async function publish(orca: OrcaWorkerApi, snapshot: BridgeSnapshot): Promise<void> {
  const serialized = JSON.stringify(snapshot)
  if (serialized === lastPublished) return
  lastPublished = serialized
  orca.panels.post('bridge.changed', snapshot)
  const online = snapshot.peers.filter((peer) => peer.online).length
  try {
    await orca.host.call('statusBar.update', {
      id: STATUS_ITEM,
      text: snapshot.state === 'connected' ? `Bridge: ${online} online` : `Bridge: ${snapshot.state}`,
      tone: TONES[snapshot.state],
      tooltip: `Peer Bridge: ${snapshot.detail}`
    })
  } catch (error: unknown) {
    orca.log(`status bar not updated: ${errorMessage(error)}`)
  }
}

async function resolveWorkspace(orca: OrcaWorkerApi, config: BridgeConfig): Promise<string> {
  if (config.workspaceId !== '') return config.workspaceId
  const focused = await orca.host.call('workspace.readContext', {})
  if (focused?.workspaceId) return focused.workspaceId
  const { workspaces } = await orca.host.call('workspace.list', {})
  const local = workspaces.find((workspace) => workspace.hostId === 'local' || workspace.hostId === null)
  if (local) return local.id
  throw new Error('Open a workspace first: Orca runs the tunnel in one of its terminals.')
}

/** Another computer pressed Share: save it as a remote Orca server, once per link. */
async function acceptOffer(orca: OrcaWorkerApi, config: BridgeConfig, port: number, online: readonly PeerInfo[], link: string): Promise<void> {
  if (pairingBusy || (await orca.storage.get(HANDLED_OFFER_KEY)) === link.slice(-32)) return
  pairingBusy = true
  try {
    await orca.storage.set(HANDLED_OFFER_KEY, link.slice(-32))
    const checked = checkLink(link, online.map((peer) => peer.port), port)
    if (!checked.ok) throw new Error(checked.error)
    const sender = online.find((peer) => peer.port === checked.port)
    const name = sender?.name ?? 'computer'
    const result = parseAddOutput(
      await runOnce(orca, {
        workspaceId: await resolveWorkspace(orca, config),
        title: 'Peer Bridge pairing',
        command: addPeerCommand(checked.link, name),
        marker: ADD_MARKER
      })
    )
    if (!result.ok) throw new Error(result.error)
    await saveBook(orca, updatePeer(await readBookFrom(orca), checked.port, { access: peerName(name) }))
    await orca.storage.delete(ERROR_KEY)
    orca.log(`${name} shared its Orca; saved as ${peerName(name)}`)
  } catch (error: unknown) {
    await orca.storage.set(ERROR_KEY, `Could not add the other computer: ${errorMessage(error)}`)
  } finally {
    pairingBusy = false
  }
}

/** A newly seen computer needs its own forward, which ssh only sets up at connect. */
async function learnPeers(orca: OrcaWorkerApi, online: readonly PeerInfo[]): Promise<boolean> {
  const before = await readBookFrom(orca)
  const book = mergeOnline(before, online)
  if (JSON.stringify(book) !== JSON.stringify(before)) await saveBook(orca, book)
  return missingForwards(book, await readForwarded(orca)).length > 0
}

async function buildSnapshot(orca: OrcaWorkerApi, config: ConfigResult, port: number, tunnel: Tunnel): Promise<BridgeSnapshot> {
  const error = await orca.storage.get(ERROR_KEY)
  return {
    state: tunnel.status.state,
    detail: tunnel.status.detail,
    configErrors: config.ok ? [] : config.errors,
    sshTarget: config.ok ? config.config.sshTarget : null,
    myPort: port,
    peersKnown: tunnel.online !== null,
    peers: toViews(await readBookFrom(orca), tunnel.online),
    pairingError: typeof error === 'string' ? error : null
  }
}

async function refresh(orca: OrcaWorkerApi): Promise<BridgeSnapshot> {
  const config = await loadConfig(orca)
  const port = config.ok ? await myPort(orca, config.config) : 0
  const tunnel = await currentTunnel(orca, port)
  if (config.ok && tunnel.online !== null) {
    if (tunnel.offer !== null) await acceptOffer(orca, config.config, port, tunnel.online, tunnel.offer)
    if ((await learnPeers(orca, tunnel.online)) && !reconnecting) return reconnect(orca)
  }
  const snapshot = await buildSnapshot(orca, config, port, tunnel)
  await publish(orca, snapshot)
  return snapshot
}

/** A tunnel terminal this plugin lost track of (Orca restarted, storage cleared). */
async function findTunnelTerminal(orca: OrcaWorkerApi): Promise<string | null> {
  try {
    const context = await orca.host.call('workspace.readContext', {})
    return context?.terminals.find((terminal) => terminal.title === TUNNEL_TITLE)?.id ?? null
  } catch {
    return null
  }
}

async function connect(orca: OrcaWorkerApi): Promise<BridgeSnapshot> {
  const result = await loadConfig(orca)
  if (!result.ok) return refresh(orca)
  const port = await myPort(orca, result.config)
  if ((await currentTunnel(orca, port)).status.state !== 'off') return refresh(orca)

  const adopted = await findTunnelTerminal(orca)
  if (adopted !== null) {
    await orca.storage.set(TERMINAL_KEY, adopted)
    orca.log(`found the running tunnel again in terminal ${adopted}`)
    return refresh(orca)
  }
  const forwarded = bookPorts(await readBookFrom(orca))
  const workspaceId = await resolveWorkspace(orca, result.config)
  const { terminalId } = await orca.host.call('terminal.create', {
    workspaceId,
    title: TUNNEL_TITLE,
    command: tunnelCommand(result.config, port, forwarded)
  })
  await orca.storage.set(TERMINAL_KEY, terminalId)
  await orca.storage.set(FORWARDED_KEY, forwarded)
  orca.log(`tunnel started in terminal ${terminalId} (port ${port}, forwards ${forwarded.join(', ') || 'none yet'})`)
  return refresh(orca)
}

async function disconnect(orca: OrcaWorkerApi): Promise<BridgeSnapshot> {
  const terminalId = await storedTerminal(orca)
  if (terminalId !== null) {
    try {
      await orca.host.call('terminal.close', { terminalId })
    } catch (error: unknown) {
      orca.log(`closing terminal ${terminalId} failed: ${errorMessage(error)}`)
    }
    await orca.storage.delete(TERMINAL_KEY)
  }
  lastTunnel = null
  return refresh(orca)
}

async function reconnect(orca: OrcaWorkerApi): Promise<BridgeSnapshot> {
  reconnecting = true
  try {
    orca.log('a new computer showed up: reconnecting so the tunnel reaches it')
    await disconnect(orca)
    return await connect(orca)
  } finally {
    reconnecting = false
  }
}

function sharePort(input: unknown): number {
  const port = typeof input === 'object' && input !== null ? (input as { port?: unknown }).port : undefined
  if (typeof port !== 'number' || !Number.isInteger(port)) throw new Error('Pick a computer to share with.')
  return port
}

async function share(orca: OrcaWorkerApi, input: unknown): Promise<BridgeSnapshot> {
  const result = await loadConfig(orca)
  if (!result.ok) throw new Error(`Finish the settings first: ${result.errors[0]}`)
  const port = await myPort(orca, result.config)
  const target = sharePort(input)
  const tunnel = await currentTunnel(orca, port)
  if (tunnel.status.state !== 'connected') throw new Error('Connect the tunnel first.')
  if (!tunnel.online?.some((peer) => peer.port === target)) throw new Error('That computer is not connected. Start Peer Bridge there first.')
  if (pairingBusy) throw new Error('Pairing is already running.')
  pairingBusy = true
  try {
    const shared = parseShareOutput(
      await runOnce(orca, {
        workspaceId: await resolveWorkspace(orca, result.config),
        title: 'Peer Bridge sharing',
        command: shareCommand(result.config, port, target),
        marker: SHARE_MARKER
      })
    )
    if (!shared.ok) {
      await orca.storage.set(ERROR_KEY, shared.error)
      throw new Error(shared.error)
    }
    await saveBook(orca, updatePeer(await readBookFrom(orca), target, { shared: true }))
    await orca.storage.delete(ERROR_KEY)
    orca.log(`shared this Orca with the computer on port ${target}`)
  } finally {
    pairingBusy = false
  }
  return refresh(orca)
}

function describe(snapshot: BridgeSnapshot): string {
  const online = snapshot.peers.filter((peer) => peer.online).map((peer) => peer.name)
  const peers = snapshot.state === 'connected' ? ` Online: ${online.join(', ') || 'no other computer'}.` : ''
  return `Peer Bridge is ${snapshot.state}: ${snapshot.configErrors[0] ?? snapshot.detail}${peers}`
}

function registerCommands(orca: OrcaWorkerApi): void {
  orca.commands.register('peer-bridge.connect', async () => describe(await connect(orca)))
  orca.commands.register('peer-bridge.disconnect', async () => describe(await disconnect(orca)))
  orca.commands.register('peer-bridge.toggle', async () => {
    const running = (await refresh(orca)).state !== 'off'
    return describe(running ? await disconnect(orca) : await connect(orca))
  })
  orca.commands.register('peer-bridge.pairCommand', async () => {
    await refresh(orca)
    return 'Open the Peer Bridge panel and press "Share this Orca" next to each computer.'
  })
}

async function autoConnect(orca: OrcaWorkerApi): Promise<void> {
  const result = await loadConfig(orca)
  if (!result.ok || !result.config.autoConnect) return
  try {
    await connect(orca)
  } catch (error: unknown) {
    orca.log(`auto-connect failed: ${errorMessage(error)}`)
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  orca.panels.handle('bridge.status', () => refresh(orca))
  orca.panels.handle('bridge.connect', () => connect(orca))
  orca.panels.handle('bridge.disconnect', () => disconnect(orca))
  orca.panels.handle('bridge.share', (input) => share(orca, input))
  registerCommands(orca)
  orca.settings.onDidChange(() => void refresh(orca))

  await autoConnect(orca)
  await refresh(orca)
  poller = setInterval(() => void refresh(orca).catch((error: unknown) => orca.log(errorMessage(error))), POLL_MS)
  // Node timers keep a process alive; let Orca stop the worker whenever it wants.
  ;(poller as unknown as { unref?: () => void }).unref?.()
}

export function deactivate(): void {
  if (poller !== null) clearInterval(poller)
  poller = null
  lastPublished = ''
  lastTunnel = null
  pairingBusy = false
  reconnecting = false
}
