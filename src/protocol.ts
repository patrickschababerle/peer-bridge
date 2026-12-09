// The panel <-> worker contract, read by src/panel.tsx and src/worker.ts.
import type { PeerPresence } from './share'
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
  /** Share needs both directions: publish and peer port set. */
  readonly canShare: boolean
  /** Whether the other computer's tunnel is up, as the SSH host sees it. */
  readonly peer: PeerPresence
  /** Name under Settings → Remote Orca Servers once the other computer shared with this one. */
  readonly access: string | null
  /** True once this computer shared its Orca with the other one. */
  readonly shared: boolean
  /** Last pairing problem, shown until the next attempt. */
  readonly pairingError: string | null
}

declare module 'orca' {
  interface PluginRequests {
    /** The tunnel's current state and what the settings resolve to. */
    'bridge.status': { output: BridgeSnapshot }
    /** Opens the tunnel terminal unless it already runs. */
    'bridge.connect': { output: BridgeSnapshot }
    /** Closes the tunnel terminal. */
    'bridge.disconnect': { output: BridgeSnapshot }
    /** Creates the access link the other computer pastes into its Peer Bridge panel. */
    'bridge.createLink': { output: { link: string } }
    /** Shares this Orca with the other computer: no links to copy. */
    'bridge.share': { output: BridgeSnapshot }
    /** Saves the other computer as a remote Orca server from its pasted link. */
    'bridge.addPeer': { input: { link: string }; output: { name: string } }
  }
  interface PluginPanelEvents {
    /** Posted to open panels whenever the snapshot changes. */
    'bridge.changed': BridgeSnapshot
  }
}
