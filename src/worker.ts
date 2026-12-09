// Runs the tunnel in an Orca terminal (`ssh` is the only program used) and keeps the status
// bar item and open panels up to date. The terminal id survives worker restarts in storage.
import type { OrcaWorkerApi } from 'orca/worker'
import { pairCommand, peerUrl, tunnelCommand } from './command'
import { parseConfig, type BridgeConfig, type ConfigResult } from './config'
import type { BridgeSnapshot } from './protocol'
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
      : `Run this here, then add the printed link on your other computer (Settings → Remote Orca Servers → Add Server):\n${snapshot.pairCommand}`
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
