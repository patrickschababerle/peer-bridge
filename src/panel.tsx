// Sidebar panel: tunnel state, connect/disconnect, and the other computers the SSH host knows,
// each with one Share button. No ports, no links to copy.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Code,
  Heading,
  plugin,
  read,
  Row,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { BridgeSnapshot, PeerView } from './protocol'
import type { TunnelState } from './status'

const snapshot = atom<BridgeSnapshot | null>(null)
const busy = atom(false)
const failure = atom<string | null>(null)
/** Port of the computer a Share is running for. */
const sharing = atom<number | null>(null)

const BADGE_TONE: Record<TunnelState, 'neutral' | 'accent' | 'success' | 'danger'> = {
  off: 'neutral',
  connecting: 'accent',
  connected: 'success',
  error: 'danger'
}

async function run(name: 'bridge.connect' | 'bridge.disconnect'): Promise<void> {
  set(busy, true)
  set(failure, null)
  try {
    set(snapshot, await plugin.request(name))
  } catch (error: unknown) {
    set(failure, error instanceof Error ? error.message : String(error))
  } finally {
    set(busy, false)
  }
}

async function share(port: number): Promise<void> {
  set(sharing, port)
  set(failure, null)
  try {
    set(snapshot, await plugin.request('bridge.share', { port }))
  } catch (error: unknown) {
    set(failure, error instanceof Error ? error.message : String(error))
  } finally {
    set(sharing, null)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('bridge.changed', (payload) => set(snapshot, payload)))
  void plugin.request('bridge.status').then((answer) => set(snapshot, answer))
}

function Controls({ state, configured }: { state: TunnelState; configured: boolean }) {
  const running = state !== 'off'
  return (
    <Row gap="xs">
      <Button icon="play" disabled={running || !configured || read(busy)} onPress={() => run('bridge.connect')}>
        Connect
      </Button>
      <Button icon="stop" variant="ghost" disabled={!running || read(busy)} onPress={() => run('bridge.disconnect')}>
        Disconnect
      </Button>
    </Row>
  )
}

function Peer({ peer, connected }: { peer: PeerView; connected: boolean }) {
  const running = read(sharing)
  const name = peer.name.replace(/-/g, ' ')
  return (
    <Card title={name}>
      <Stack gap="xs">
        <Row justify="between">
          <Text size="sm">{peer.access !== null ? `You can open it: Remote Orca Servers → ${peer.access}` : 'You cannot open it yet.'}</Text>
          <Badge tone={peer.online ? 'success' : 'neutral'}>{peer.online ? 'online' : 'offline'}</Badge>
        </Row>
        <Text size="sm">{peer.shared ? 'It can open this Orca.' : 'It cannot open this Orca yet.'}</Text>
        <Button
          icon="globe"
          disabled={running !== null || !connected || !peer.online}
          onPress={() => void share(peer.port)}
        >
          {running === peer.port ? 'Sharing…' : peer.shared ? `Share again with ${name}` : `Share this Orca with ${name}`}
        </Button>
      </Stack>
    </Card>
  )
}

function Computers({ data }: { data: BridgeSnapshot }) {
  const connected = data.state === 'connected'
  return (
    <Stack gap="sm">
      <Text muted size="sm">
        Press Share next to each computer once; on the other computer, press Share for this one. Orca remembers them
        from then on.
      </Text>
      {data.peers.length === 0 ? (
        <Text muted size="sm">
          {connected && data.peersKnown
            ? 'No other computer is connected yet. Start Peer Bridge with the same SSH host there.'
            : 'Connect to see your other computers.'}
        </Text>
      ) : (
        data.peers.map((peer) => <Peer key={String(peer.port)} peer={peer} connected={connected} />)
      )}
      {data.pairingError !== null ? <Callout tone="danger" title="Pairing did not work">{data.pairingError}</Callout> : null}
    </Stack>
  )
}

export default function Panel() {
  const data = read(snapshot)
  if (data === null) return <Text muted>Loading…</Text>
  const error = read(failure)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Peer Bridge</Heading>
        <Badge tone={BADGE_TONE[data.state]}>{data.state}</Badge>
      </Row>
      {data.configErrors.length > 0 ? (
        <Callout tone="warning" title="Finish the settings first" icon="settings">
          {data.configErrors.join(' ')} Settings → Plugins → Peer Bridge.
        </Callout>
      ) : (
        <Text muted size="sm">
          {data.detail}
          {data.state === 'connected' ? null : (
            <>
              {' '}Via <Code>{data.sshTarget ?? '-'}</Code>.
            </>
          )}
        </Text>
      )}
      {error !== null ? <Callout tone="danger" title="That did not work">{error}</Callout> : null}
      <Controls state={data.state} configured={data.configErrors.length === 0} />
      {data.configErrors.length === 0 ? <Computers data={data} /> : null}
    </Stack>
  )
}
