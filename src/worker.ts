// Runs the tunnel in an Orca terminal (`ssh` is the only program used) and keeps the status
// bar item and open panels up to date. The terminal id survives worker restarts in storage.
import type { OrcaWorkerApi } from 'orca/worker'
import { pairCommand, peerUrl, tunnelCommand } from './command'
import { parseConfig, type BridgeConfig, type ConfigResult } from './config'
import {
  ADD_MARKER,
  addPeerCommand,
  checkPastedLink,
  createLinkCommand,
  LINK_MARKER,
  parseAddOutput,
  parseLinkOutput,
  peerName
} from './pairing'
import type { BridgeSnapshot } from './protocol'
import { runOnce } from './runner'
import { parseOffer, parsePresence, parseShareOutput, SHARE_MARKER, shareCommand, type PeerPresence } from './share'
import { OFF, parseStatus, type TunnelState, type TunnelStatus } from './status'

const TERMINAL_KEY = 'terminalId'
const STATUS_ITEM = 'bridge'
const POLL_MS = 3000
const READ_LINES = 150
const ACCESS_KEY = 'access'
const SHARED_KEY = 'shared'
const HANDLED_OFFER_KEY = 'handledOffer'
const ERROR_KEY = 'pairingError'

const TONES: Record<TunnelState, 'neutral' | 'accent' | 'success' | 'danger'> = {
  off: 'neutral',
  connecting: 'accent',
  connected: 'success',
  error: 'danger'
}

let poller: ReturnType<typeof setInterval> | null = null
let lastPublished = ''
let pairingBusy = false

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function loadConfig(orca: OrcaWorkerApi): Promise<ConfigResult> {
  return parseConfig(await orca.settings.get())
}

async function storedTerminal(orca: OrcaWorkerApi): Promise<string | null> {
  const value = await orca.storage.get(TERMINAL_KEY)
  return typeof value === 'string' && value !== '' ? value : null
}

interface Tunnel {
  readonly status: TunnelStatus
  readonly peer: PeerPresence
  readonly offer: string | null
}

const NO_TUNNEL: Tunnel = { status: OFF, peer: 'unknown', offer: null }
const BUSY: TunnelStatus = { state: 'connecting', detail: 'Orca is busy; checking the tunnel again shortly.' }

/** Orca busy or restarting: the terminal is most likely still there, so keep it. */
function isTransient(error: unknown): boolean {
  const { code, retryable } = (error ?? {}) as { code?: unknown; retryable?: unknown }
  return retryable === true || code === 'runtime_unavailable'
}

let lastTunnel: Tunnel | null = null

/** null when the terminal is gone (closed by hand, Orca restarted, plugin reloaded). */
async function readTunnel(orca: OrcaWorkerApi, terminalId: string): Promise<Tunnel | null> {
  try {
    const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: READ_LINES })
    const status = parseStatus(lines)
    lastTunnel = {
      status,
      peer: status.state === 'connected' ? parsePresence(lines) : 'unknown',
      offer: parseOffer(lines)
    }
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

async function currentTunnel(orca: OrcaWorkerApi): Promise<Tunnel> {
  const terminalId = await storedTerminal(orca)
  if (terminalId === null) return NO_TUNNEL
  const tunnel = await readTunnel(orca, terminalId)
  if (tunnel !== null) return tunnel
  await orca.storage.delete(TERMINAL_KEY)
  return NO_TUNNEL
}

async function currentStatus(orca: OrcaWorkerApi): Promise<TunnelStatus> {
  return (await currentTunnel(orca)).status
}

interface Pairing {
  readonly access: string | null
  readonly shared: boolean
  readonly pairingError: string | null
}

async function readPairing(orca: OrcaWorkerApi): Promise<Pairing> {
  const [access, shared, pairingError] = await Promise.all([
    orca.storage.get(ACCESS_KEY),
    orca.storage.get(SHARED_KEY),
    orca.storage.get(ERROR_KEY)
  ])
  return {
    access: typeof access === 'string' ? access : null,
    shared: shared === true,
    pairingError: typeof pairingError === 'string' ? pairingError : null
  }
}

function toSnapshot(result: ConfigResult, tunnel: Tunnel, pairing: Pairing): BridgeSnapshot {
  const config: BridgeConfig | null = result.ok ? result.config : null
  const status = tunnel.status
  return {
    ...pairing,
    canShare: config !== null && config.publishPort !== 0 && config.peerPort !== 0,
    peer: tunnel.peer,
    state: status.state,
    detail: status.detail,
    configErrors: result.ok ? [] : result.errors,
    sshTarget: config?.sshTarget ?? null,
    publishPort: config?.publishPort ?? 0,
    peerPort: config?.peerPort ?? 0,
    pairCommand: config ? pairCommand(config) : null,
    peerUrl: config ? peerUrl(config) : null
  }
}

async function publish(orca: OrcaWorkerApi, snapshot: BridgeSnapshot): Promise<void> {
  const serialized = JSON.stringify(snapshot)
  if (serialized === lastPublished) return
  lastPublished = serialized
  orca.panels.post('bridge.changed', snapshot)
  try {
    await orca.host.call('statusBar.update', {
      id: STATUS_ITEM,
      text: `Bridge: ${snapshot.state}`,
      tone: TONES[snapshot.state],
      tooltip: `Peer Bridge: ${snapshot.detail}`
    })
  } catch (error: unknown) {
    orca.log(`status bar not updated: ${errorMessage(error)}`)
  }
}

async function refresh(orca: OrcaWorkerApi): Promise<BridgeSnapshot> {
  const config = await loadConfig(orca)
  const tunnel = await currentTunnel(orca)
  if (config.ok && tunnel.offer !== null) await acceptOffer(orca, config.config, tunnel.offer)
  const snapshot = toSnapshot(config, tunnel, await readPairing(orca))
  await publish(orca, snapshot)
  return snapshot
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

const TUNNEL_TITLE = 'Peer Bridge tunnel'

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
  if ((await currentStatus(orca)).state !== 'off') return refresh(orca)

  const adopted = await findTunnelTerminal(orca)
  if (adopted !== null) {
    await orca.storage.set(TERMINAL_KEY, adopted)
    orca.log(`found the running tunnel again in terminal ${adopted}`)
    return refresh(orca)
  }
  const workspaceId = await resolveWorkspace(orca, result.config)
  const { terminalId } = await orca.host.call('terminal.create', {
    workspaceId,
    title: TUNNEL_TITLE,
    command: tunnelCommand(result.config)
  })
  await orca.storage.set(TERMINAL_KEY, terminalId)
  orca.log(`tunnel started in terminal ${terminalId} (workspace ${workspaceId})`)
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
  return refresh(orca)
}

async function readyConfig(orca: OrcaWorkerApi): Promise<BridgeConfig> {
  const result = await loadConfig(orca)
  if (!result.ok) throw new Error(`Finish the settings first: ${result.errors[0]}`)
  return result.config
}

async function createLink(orca: OrcaWorkerApi): Promise<{ link: string }> {
  const config = await readyConfig(orca)
  if (config.publishPort === 0) throw new Error('Publishing is off (publish port 0): the other computer cannot reach this Orca.')
  const lines = await runOnce(orca, {
    workspaceId: await resolveWorkspace(orca, config),
    title: 'Peer Bridge pairing',
    command: createLinkCommand(config.publishPort),
    marker: LINK_MARKER
  })
  const result = parseLinkOutput(lines)
  if (!result.ok) throw new Error(result.error)
  orca.log('pairing link created')
  return { link: result.link }
}

async function addPeer(orca: OrcaWorkerApi, input: unknown): Promise<{ name: string }> {
  const config = await readyConfig(orca)
  if (config.peerPort === 0) throw new Error('The peer port is off (0): there is no tunnel to the other computer.')
  if ((await currentStatus(orca)).state !== 'connected') throw new Error('Connect the tunnel first.')
  const raw = typeof input === 'object' && input !== null ? (input as { link?: unknown }).link : undefined
  const checked = checkPastedLink(typeof raw === 'string' ? raw : '', config.peerPort, config.publishPort)
  if (!checked.ok) throw new Error(checked.error)
  const lines = await runOnce(orca, {
    workspaceId: await resolveWorkspace(orca, config),
    title: 'Peer Bridge pairing',
    command: addPeerCommand(checked.link, config.peerPort),
    marker: ADD_MARKER
  })
  const result = parseAddOutput(lines)
  if (!result.ok) throw new Error(result.error)
  const name = peerName(config.peerPort)
  orca.log(`paired with the other computer as ${name}`)
  return { name }
}

/** The other computer pressed Share: save it as a remote Orca server, once per link. */
async function acceptOffer(orca: OrcaWorkerApi, config: BridgeConfig, link: string): Promise<void> {
  if (pairingBusy || (await orca.storage.get(HANDLED_OFFER_KEY)) === link.slice(-32)) return
  pairingBusy = true
  try {
    await orca.storage.set(HANDLED_OFFER_KEY, link.slice(-32))
    const checked = checkPastedLink(link, config.peerPort, config.publishPort)
    if (!checked.ok) throw new Error(checked.error)
    const result = parseAddOutput(
      await runOnce(orca, {
        workspaceId: await resolveWorkspace(orca, config),
        title: 'Peer Bridge pairing',
        command: addPeerCommand(checked.link, config.peerPort),
        marker: ADD_MARKER
      })
    )
    if (!result.ok) throw new Error(result.error)
    await orca.storage.set(ACCESS_KEY, peerName(config.peerPort))
    await orca.storage.delete(ERROR_KEY)
    orca.log(`the other computer shared its Orca; saved as ${peerName(config.peerPort)}`)
  } catch (error: unknown) {
    await orca.storage.set(ERROR_KEY, `Could not add the other computer: ${errorMessage(error)}`)
  } finally {
    pairingBusy = false
  }
}

async function share(orca: OrcaWorkerApi): Promise<BridgeSnapshot> {
  const config = await readyConfig(orca)
  if (config.publishPort === 0 || config.peerPort === 0) {
    throw new Error('Sharing needs both directions: set the publish port and the peer port.')
  }
  const tunnel = await currentTunnel(orca)
  if (tunnel.status.state !== 'connected') throw new Error('Connect the tunnel first.')
  if (tunnel.peer === 'offline') throw new Error('The other computer is not connected. Start Peer Bridge there first.')
  if (pairingBusy) throw new Error('Pairing is already running.')
  pairingBusy = true
  try {
    const result = parseShareOutput(
      await runOnce(orca, {
        workspaceId: await resolveWorkspace(orca, config),
        title: 'Peer Bridge sharing',
        command: shareCommand(config),
        marker: SHARE_MARKER
      })
    )
    if (!result.ok) {
      await orca.storage.set(ERROR_KEY, result.error)
      throw new Error(result.error)
    }
    await orca.storage.set(SHARED_KEY, true)
    await orca.storage.delete(ERROR_KEY)
    orca.log('shared this Orca with the other computer')
  } finally {
    pairingBusy = false
  }
  return refresh(orca)
}

function describe(snapshot: BridgeSnapshot): string {
  return `Peer Bridge is ${snapshot.state}: ${snapshot.configErrors[0] ?? snapshot.detail}`
}

function registerCommands(orca: OrcaWorkerApi): void {
  orca.commands.register('peer-bridge.connect', async () => describe(await connect(orca)))
  orca.commands.register('peer-bridge.disconnect', async () => describe(await disconnect(orca)))
  orca.commands.register('peer-bridge.toggle', async () => {
    const running = (await currentStatus(orca)).state !== 'off'
    return describe(running ? await disconnect(orca) : await connect(orca))
  })
  orca.commands.register('peer-bridge.pairCommand', async () => {
    const snapshot = await refresh(orca)
    return snapshot.pairCommand === null
      ? 'Publishing is off (publish port 0), so the other computer cannot pair with this Orca.'
      : 'Open the Peer Bridge panel and press "Share this Orca" on each computer.'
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
  orca.panels.handle('bridge.share', () => share(orca))
  orca.panels.handle('bridge.createLink', () => createLink(orca))
  orca.panels.handle('bridge.addPeer', (input) => addPeer(orca, input))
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
}
