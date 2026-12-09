// Sidebar panel: tunnel state, connect/disconnect, and the one-time pairing steps.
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
import type { BridgeSnapshot } from './protocol'
import type { TunnelState } from './status'

const snapshot = atom<BridgeSnapshot | null>(null)
const busy = atom(false)
const failure = atom<string | null>(null)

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

function Pairing({ data }: { data: BridgeSnapshot }) {
  return (
    <Card title="Pair once" description="Do this in both directions, with the tunnel connected on both computers.">
      <Stack gap="sm">
        {data.pairCommand !== null ? (
          <Stack gap="xs">
            <Text size="sm">1. Run on this computer:</Text>
            <Code block>{data.pairCommand}</Code>
            <Text size="sm">2. On the other computer: Settings → Remote Orca Servers → Add Server, paste the printed link.</Text>
          </Stack>
        ) : (
          <Text muted size="sm">Publishing is off: the other computer cannot reach this Orca.</Text>
        )}
        {data.peerUrl !== null ? (
          <Text muted size="sm">
            The other computer's Orca answers here at <Code>{data.peerUrl}</Code>.
          </Text>
        ) : null}
      </Stack>
    </Card>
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
          {data.detail} Via <Code>{data.sshTarget ?? '-'}</Code>.
        </Text>
      )}
      {error !== null ? <Callout tone="danger" title="That did not work">{error}</Callout> : null}
      <Controls state={data.state} configured={data.configErrors.length === 0} />
      {data.configErrors.length === 0 ? <Pairing data={data} /> : null}
    </Stack>
  )
}
