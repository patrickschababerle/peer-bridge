// Builds the ssh tunnel command from a validated config (see config.ts: no value can carry
// quotes, spaces or shell metacharacters, so no further quoting is needed).
import type { BridgeConfig } from './config'
import { remoteCommand } from './share'

export const MARKER = '[peer-bridge]'
export const RETRY_SECONDS = 5
const KEEPALIVE_SECONDS = 30
const LOOPBACK = '127.0.0.1'

export function sshArgs(config: BridgeConfig): string[] {
  const options = [
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', `ServerAliveInterval=${KEEPALIVE_SECONDS}`,
    '-o', 'ServerAliveCountMax=3',
    '-o', 'LogLevel=VERBOSE'
  ]
  const port = config.sshPort === 22 ? [] : ['-p', String(config.sshPort)]
  const publish = config.publishPort === 0
    ? []
    : ['-R', `${LOOPBACK}:${config.publishPort}:${LOOPBACK}:${config.localOrcaPort}`]
  const peer = config.peerPort === 0
    ? []
    : ['-L', `${LOOPBACK}:${config.peerPort}:${LOOPBACK}:${config.peerPort}`]
  // -a/-x: no agent or X11 forwarding, even if ~/.ssh/config turns them on for this host.
  // --: the target can never be read as an option (config.ts already refuses a leading dash).
  // -tt: the SSH host's mailbox script (share.ts) gets a terminal, so it ends with the connection.
  return ['-tt', '-a', '-x', ...options, ...port, ...publish, ...peer, '--', config.sshTarget]
}

/** sshArgs plus the remote command; the last element is quoted for the shell (base64, safe). */
function sshCommandLine(config: BridgeConfig): string {
  return ['ssh', ...sshArgs(config), `"${remoteCommand(config)}"`].join(' ')
}

/** The marker split by "" so the shell joins it in output, while the echoed command line
 *  (which the terminal also shows) never matches it. */
function echoMarker(text: string): string {
  return `echo "[peer""-bridge] ${text}"`
}

/** A POSIX loop, run through sh so it works whatever the person's login shell is. */
export function tunnelCommand(config: BridgeConfig): string {
  const ssh = sshCommandLine(config)
  // One loop per port pair on this machine: a second one (a lost terminal, a second Orca
  // window) would only fight the first over the same ports. The pid file is removed on exit;
  // a stale one (crash) is ignored because its pid no longer runs.
  const lock = `l="\${TMPDIR:-/tmp}/peer-bridge-${config.publishPort}-${config.peerPort}.pid"`
  const guard = [
    `${lock};`,
    `if [ -f "$l" ] && kill -0 "$(cat "$l")" 2>/dev/null; then ${echoMarker('already running in another terminal (pid $(cat "$l"))')}; exit 0; fi;`,
    'echo $$ > "$l"; trap "rm -f \"$l\"; exit" INT TERM HUP; trap "rm -f \"$l\"" EXIT;'
  ].join(' ')
  const loop = [
    guard,
    'while :; do',
    `${echoMarker('connecting')};`,
    `${ssh};`,
    `${echoMarker(`disconnected (exit $?), retrying in ${RETRY_SECONDS}s`)};`,
    `sleep ${RETRY_SECONDS}; done`
  ].join(' ')
  return `sh -c '${loop}'`
}

/** What to run on this machine so the peer can pair with this Orca through the tunnel. */
export function pairCommand(config: BridgeConfig): string | null {
  return config.publishPort === 0 ? null : `orca pair --address ws://${LOOPBACK}:${config.publishPort}`
}

/** Where the peer's Orca answers on this machine once the tunnel is up. */
export function peerUrl(config: BridgeConfig): string | null {
  return config.peerPort === 0 ? null : `ws://${LOOPBACK}:${config.peerPort}`
}
