// The panel <-> worker contract, read by src/panel.tsx and src/worker.ts.
import type { TunnelState } from './status'

export interface BridgeSnapshot {
  readonly state: TunnelState
  readonly detail: string
  readonly configErrors: readonly string[]
  readonly sshTarget: string | null
  readonly publishPort: number
  readonly peerPort: number
  readonly pairCommand: string | null
  readonly peerUrl: string | null
}

declare module 'orca' {
  interface PluginRequests {
    /** The tunnel's current state and what the settings resolve to. */
    'bridge.status': { output: BridgeSnapshot }
    /** Opens the tunnel terminal unless it already runs. */
    'bridge.connect': { output: BridgeSnapshot }
    /** Closes the tunnel terminal. */
    'bridge.disconnect': { output: BridgeSnapshot }
  }
  interface PluginPanelEvents {
    /** Posted to open panels whenever the snapshot changes. */
    'bridge.changed': BridgeSnapshot
  }
}
