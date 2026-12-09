// Sidebar panel: tunnel state, connect/disconnect, and the one-time pairing steps.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Code,
  Heading,
  Input,
  plugin,
  read,
  Row,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { MAX_LINK_LENGTH } from './pairing'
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

const link = atom<string | null>(null)
const pasted = atom('')
const pairing = atom(false)
const pairFailure = atom<string | null>(null)
const paired = atom<string | null>(null)

async function pair<T>(action: () => Promise<T>, done: (value: T) => void): Promise<void> {
  set(pairing, true)
  set(pairFailure, null)
  try {
    done(await action())
  } catch (error: unknown) {
    set(pairFailure, error instanceof Error ? error.message : String(error))
  } finally {
    set(pairing, false)
  }
}

function createLink(): Promise<void> {
  set(paired, null)
  return pair(() => plugin.request('bridge.createLink'), (answer) => set(link, answer.link))
}

function addPeer(): Promise<void> {
  set(link, null)
  return pair(
    () => plugin.request('bridge.addPeer', { link: read(pasted) }),
    (answer) => {
      set(pasted, '')
      set(paired, answer.name)
    }
  )
}

function ManualPairing({ data }: { data: BridgeSnapshot }) {
  const current = read(link)
  const working = read(pairing)
  const problem = read(pairFailure)
  const done = read(paired)
  const connected = data.state === 'connected'
  return (
    <Card title="Pair once" description="Once per direction: create the link here, paste it in Peer Bridge on the other computer.">
      <Stack gap="sm">
        {data.publishPort !== 0 ? (
          <Stack gap="xs">
            <Button icon="link" disabled={working} onPress={() => void createLink()}>
              Create link for the other computer
            </Button>
            {current !== null ? (
              <Stack gap="xs">
                <Code block>{current}</Code>
                <Text muted size="sm">Copy it and paste it on the other computer. It grants access to this Orca: send it only to yourself.</Text>
              </Stack>
            ) : null}
          </Stack>
        ) : null}
        {data.peerPort !== 0 ? (
          <Stack gap="xs">
            <Input
              label="Add the other computer"
              placeholder="orca://pair?code=…"
              type="password"
              value={read(pasted)}
              maxLength={MAX_LINK_LENGTH}
              disabled={working}
              onChange={(value) => set(pasted, value)}
              onSubmit={() => void addPeer()}
            />
            <Button icon="check" disabled={working || !connected || read(pasted).trim() === ''} onPress={() => void addPeer()}>
              Add
            </Button>
            {!connected ? <Text muted size="sm">Connect the tunnel first.</Text> : null}
          </Stack>
        ) : null}
        {problem !== null ? <Callout tone="danger" title="Pairing did not work">{problem}</Callout> : null}
        {done !== null ? (
          <Callout tone="success" title="Paired">
            The other computer is saved as {done} under Settings → Remote Orca Servers.
          </Callout>
        ) : null}
      </Stack>
    </Card>
  )
}

const PEER_TONE = { online: 'success', offline: 'neutral', unknown: 'neutral' } as const

function share(): Promise<void> {
  return pair(() => plugin.request('bridge.share'), (answer) => set(snapshot, answer))
}

function OtherComputer({ data }: { data: BridgeSnapshot }) {
  const working = read(pairing)
  const problem = read(pairFailure) ?? data.pairingError
  const connected = data.state === 'connected'
  return (
    <Card title="Other computer" description="Press Share on each computer once. Orca remembers both from then on.">
      <Stack gap="sm">
        <Row justify="between">
          <Text size="sm">Tunnel on the other computer</Text>
          <Badge tone={PEER_TONE[data.peer]}>{connected ? data.peer : 'unknown'}</Badge>
        </Row>
        <Text size="sm">
          {data.access !== null
            ? `You can open it: Settings → Remote Orca Servers → ${data.access}.`
            : 'You cannot open it yet: press Share on the other computer.'}
        </Text>
        <Text size="sm">{data.shared ? 'It can open this Orca.' : 'It cannot open this Orca yet.'}</Text>
        <Button
          icon="globe"
          disabled={working || !connected || data.peer !== 'online'}
          onPress={() => void share()}
        >
          {data.shared ? 'Share this Orca again' : 'Share this Orca'}
        </Button>
        {connected && data.peer === 'offline' ? (
          <Text muted size="sm">Start Peer Bridge on the other computer to share.</Text>
        ) : null}
        {problem !== null ? <Callout tone="danger" title="Sharing did not work">{problem}</Callout> : null}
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
      {data.configErrors.length > 0 ? null : data.canShare ? <OtherComputer data={data} /> : <ManualPairing data={data} />}
    </Stack>
  )
}
