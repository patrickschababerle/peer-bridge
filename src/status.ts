// Reads the tunnel terminal's newest output and decides what state the tunnel is in.
// Only the newest attempt counts: everything after the last "connecting" marker.
import { MARKER } from './command'

export type TunnelState = 'off' | 'connecting' | 'connected' | 'error'

export interface TunnelStatus {
  readonly state: TunnelState
  readonly detail: string
}

const CONNECTING = `${MARKER} connecting`
const DISCONNECTED = `${MARKER} disconnected`
const DUPLICATE = `${MARKER} already running`
const AUTHENTICATED = /^Authenticated to (\S+)/

const FAILURES: readonly RegExp[] = [
  /remote port forwarding failed/i,
  /Address already in use/i,
  /cannot listen to port/i,
  /Could not request local forwarding/i,
  /Permission denied/i,
  /Could not resolve hostname/i,
  /Connection refused/i,
  /timed out/i,
  /Host key verification failed/i,
  /Network is unreachable/i,
  /No route to host/i,
  /Connection closed/i
]

const MAX_DETAIL = 200
// eslint-disable-next-line no-control-regex
const CONTROL = /\u001b\[[0-9;]*[A-Za-z]|[\u0000-\u001f\u007f]/g

/** Terminal output may carry escape codes or a long server banner: show a short, plain line. */
function clean(line: string): string {
  const plain = line.replace(CONTROL, '').trim()
  return plain.length > MAX_DETAIL ? `${plain.slice(0, MAX_DETAIL - 1)}…` : plain
}

export const OFF: TunnelStatus = { state: 'off', detail: 'Tunnel is not running.' }

function newestAttempt(lines: readonly string[]): readonly string[] {
  const start = lines.map((line) => line.trim()).lastIndexOf(CONNECTING)
  return start === -1 ? [] : lines.slice(start + 1).map((line) => line.trim())
}

export function parseStatus(lines: readonly string[]): TunnelStatus {
  const duplicate = lines.map((line) => line.trim()).find((line) => line.startsWith(DUPLICATE))
  if (duplicate) return { state: 'error', detail: clean(`Tunnel ${duplicate.slice(MARKER.length + 1)}. Disconnect, then close that terminal.`) }
  const attempt = newestAttempt(lines)
  const failure = attempt.find((line) => FAILURES.some((pattern) => pattern.test(line)))
  if (failure) return { state: 'error', detail: clean(failure) }

  const dropped = attempt.find((line) => line.startsWith(DISCONNECTED))
  if (dropped) return { state: 'error', detail: clean(dropped.slice(MARKER.length)) }

  const authenticated = attempt.map((line) => AUTHENTICATED.exec(line)).find(Boolean)
  if (authenticated) return { state: 'connected', detail: clean(`Connected through ${authenticated[1]}.`) }

  return { state: 'connecting', detail: 'Connecting…' }
}
