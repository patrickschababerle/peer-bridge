// The panel <-> worker contract, read by src/panel.tsx and src/worker.ts.
import type { TunnelState } from './status'

/** Another computer the SSH host listed at least once. */
export interface PeerView {
  readonly port: number
  readonly name: string
  /** Its tunnel is up right now, as the SSH host sees it. */
  readonly online: boolean
  /** Name under Settings → Remote Orca Servers once it shared with this computer. */
  readonly access: string | null
  /** True once this computer shared its Orca with it. */
  readonly shared: boolean
}

export interface BridgeSnapshot {
  readonly state: TunnelState
  readonly detail: string
  readonly configErrors: readonly string[]
  readonly sshTarget: string | null
  /** This computer's port on the SSH host (picked automatically unless set), 0 before known. */
  readonly myPort: number
  /** False until the SSH host sent its first list of computers. */
  readonly peersKnown: boolean
  readonly peers: readonly PeerView[]
  /** Last pairing problem, shown until the next attempt. */
  readonly pairingError: string | null
}

declare module 'orca' {
  interface PluginRequests {
    /** The tunnel's current state and the computers the SSH host knows. */
    'bridge.status': { output: BridgeSnapshot }
    /** Opens the tunnel terminal unless it already runs. */
    'bridge.connect': { output: BridgeSnapshot }
    /** Closes the tunnel terminal. */
    'bridge.disconnect': { output: BridgeSnapshot }
    /** Shares this Orca with another computer: no links to copy. */
    'bridge.share': { input: { port: number }; output: BridgeSnapshot }
  }
  interface PluginPanelEvents {
    /** Posted to open panels whenever the snapshot changes. */
    'bridge.changed': BridgeSnapshot
  }
}
