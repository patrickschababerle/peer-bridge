// Builds the ssh tunnel command from a validated config (see config.ts: no value can carry
// quotes, spaces or shell metacharacters, so no further quoting is needed).
//
// Ports: every computer offers its Orca on the SSH host at its own port (myPort) and reaches
// each other computer at that computer's port, forwarded to the same number on loopback here.
import type { BridgeConfig } from './config'
import { LOCAL_NAME, remoteCommand } from './share'

export const MARKER = '[peer-bridge]'
export const RETRY_SECONDS = 5
const KEEPALIVE_SECONDS = 30
const LOCK_WAIT_SECONDS = 5
const LOOPBACK = '127.0.0.1'

export function sshArgs(config: BridgeConfig, myPort: number, peerPorts: readonly number[]): string[] {
  const options = [
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', `ServerAliveInterval=${KEEPALIVE_SECONDS}`,
    '-o', 'ServerAliveCountMax=3',
    '-o', 'LogLevel=VERBOSE'
  ]
  const port = config.sshPort === 22 ? [] : ['-p', String(config.sshPort)]
  const publish = ['-R', `${LOOPBACK}:${myPort}:${LOOPBACK}:${config.localOrcaPort}`]
  const peers = [...new Set(peerPorts)]
    .filter((peer) => peer !== myPort && peer !== config.localOrcaPort)
    .sort((a, b) => a - b)
    .flatMap((peer) => ['-L', `${LOOPBACK}:${peer}:${LOOPBACK}:${peer}`])
  // -a/-x: no agent or X11 forwarding, even if ~/.ssh/config turns them on for this host.
  // --: the target can never be read as an option (config.ts already refuses a leading dash).
  // -tt: the SSH host's coordination script (share.ts) gets a terminal, so it ends with the connection.
  return ['-tt', '-a', '-x', ...options, ...port, ...publish, ...peers, '--', config.sshTarget]
}

/** The marker split by "" so the shell joins it in output, while the echoed command line
 *  (which the terminal also shows) never matches it. */
function echoMarker(text: string): string {
  return `echo "[peer""-bridge] ${text}"`
}

/**
 * One loop per port on this machine: a second one (a lost terminal, a second Orca window) would
 * only fight the first over the same ports. It waits a moment for a loop that is shutting down
 * (a reconnect); a stale pid file (crash) is ignored because its pid no longer runs.
 */
function lockGuard(myPort: number): string {
  const held = '[ -f "$l" ] && kill -0 "$(cat "$l")" 2>/dev/null'
  return [
    `l="\${TMPDIR:-/tmp}/peer-bridge-${myPort}.pid";`,
    `i=0; while ${held} && [ $i -lt ${LOCK_WAIT_SECONDS} ]; do sleep 1; i=$((i+1)); done;`,
    `if ${held}; then ${echoMarker('already running in another terminal (pid $(cat "$l"))')}; exit 0; fi;`,
    'echo $$ > "$l"; trap "rm -f \\"$l\\"; exit" INT TERM HUP; trap "rm -f \\"$l\\"" EXIT;'
  ].join(' ')
}

/** A POSIX loop, run through sh so it works whatever the person's login shell is. */
export function tunnelCommand(config: BridgeConfig, myPort: number, peerPorts: readonly number[]): string {
  const ssh = ['ssh', ...sshArgs(config, myPort, peerPorts), `"${remoteCommand(myPort)}"`].join(' ')
  const loop = [
    lockGuard(myPort),
    config.computerName === '' ? `${LOCAL_NAME};` : `n=${config.computerName};`,
    'while :; do',
    `${echoMarker('connecting')};`,
    `${ssh};`,
    `${echoMarker(`disconnected (exit $?), retrying in ${RETRY_SECONDS}s`)};`,
    `sleep ${RETRY_SECONDS}; done`
  ].join(' ')
  return `sh -c '${loop}'`
}
