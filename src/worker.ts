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
import { OFF, parseStatus, type TunnelState, type TunnelStatus } from './status'

const TERMINAL_KEY = 'terminalId'
const STATUS_ITEM = 'bridge'
const POLL_MS = 3000
const READ_LINES = 60

const TONES: Record<TunnelState, 'neutral' | 'accent' | 'success' | 'danger'> = {
  off: 'neutral',
  connecting: 'accent',
  connected: 'success',
  error: 'danger'
}

let poller: ReturnType<typeof setInterval> | null = null
let lastPublished = ''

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

/** null when the terminal is gone (closed by hand, Orca restarted, plugin reloaded). */
async function readTunnel(orca: OrcaWorkerApi, terminalId: string): Promise<TunnelStatus | null> {
  try {
    const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: READ_LINES })
    return parseStatus(lines)
  } catch (error: unknown) {
    orca.log(`tunnel terminal ${terminalId} is gone: ${errorMessage(error)}`)
    return null
  }
}

async function currentStatus(orca: OrcaWorkerApi): Promise<TunnelStatus> {
  const terminalId = await storedTerminal(orca)
  if (terminalId === null) return OFF
  const status = await readTunnel(orca, terminalId)
  if (status !== null) return status
  await orca.storage.delete(TERMINAL_KEY)
  return OFF
}

function toSnapshot(result: ConfigResult, status: TunnelStatus): BridgeSnapshot {
  const config: BridgeConfig | null = result.ok ? result.config : null
  return {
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
  const snapshot = toSnapshot(await loadConfig(orca), await currentStatus(orca))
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

async function connect(orca: OrcaWorkerApi): Promise<BridgeSnapshot> {
  const result = await loadConfig(orca)
  if (!result.ok) return refresh(orca)
  if ((await currentStatus(orca)).state !== 'off') return refresh(orca)

  const workspaceId = await resolveWorkspace(orca, result.config)
  const { terminalId } = await orca.host.call('terminal.create', {
    workspaceId,
    title: 'Peer Bridge tunnel',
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
      : 'Open the Peer Bridge panel: "Create link" here, then paste the link into "Add the other computer" on the other computer.'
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
}
