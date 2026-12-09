// The SSH host coordinates the computers, without storing anything. While a tunnel runs, a small
// POSIX script there (sent with the ssh command, nothing installed) keeps one empty named pipe
// per computer: ~/.peer-bridge/<port>.<computer name>. The set of pipes whose port also listens
// is the list of computers online; each pipe is that computer's mailbox. A pipe holds nothing at
// rest: what one computer writes goes straight from its ssh session into the other's.
//
// Share: this computer asks its own Orca for an access link (`orca pair`) and writes it into the
// other computer's pipe. The other computer's tunnel terminal prints it, its worker checks it and
// saves this computer as a remote Orca server. Pure functions only, tested without Orca.
import type { BridgeConfig } from './config'

export const PEERS_MARKER = '[peer-bridge:peers]'
export const OFFER_MARKER = '[peer-bridge:offer]'
export const SHARE_MARKER = '[peer-bridge:share]'
export const MAILBOX_DIR = '.peer-bridge'
const CHUNK = 40
const SEND_TIMEOUT_SECONDS = 15
const PRESENCE_SECONDS = 3
const MAX_NAME = 40
const LINK_PATTERN = /^orca:\/\/pair\?code=[A-Za-z0-9_-]+={0,2}$/
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,40}$/

export interface PeerInfo {
  readonly port: number
  readonly name: string
}

export type ShareResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

/** Shell snippet (local side) that sets $n to this computer's name in safe characters. */
export const LOCAL_NAME =
  `n=$( (scutil --get ComputerName 2>/dev/null || hostname) | tr " " "-" | tr -cd "A-Za-z0-9._-" | cut -c1-${MAX_NAME})`

/** The script the SSH host runs for the tunnel's lifetime; $1 is this computer's name. */
export function remoteScript(myPort: number): string {
  return [
    `D="$HOME/${MAILBOX_DIR}"; me=${myPort}`,
    `n=$(printf "%s" "$1" | tr -cd "A-Za-z0-9._-" | cut -c1-${MAX_NAME}); [ -n "$n" ] || n=computer`,
    'umask 077; f=""',
    'if mkdir -p "$D"; then rm -f "$D/$me".*; f="$D/$me.$n"; mkfifo "$f" || f=""; fi',
    `trap '[ -n "$f" ] && rm -f "$f"; rmdir "$D" 2>/dev/null' EXIT`,
    `trap 'exit 0' HUP INT TERM`,
    '( last="-"; while :; do',
    '    open=$(ss -ltnH 2>/dev/null); now=""',
    '    for p in "$D"/*.*; do',
    '      [ -p "$p" ] || continue; b=${p##*/}; port=${b%%.*}; name=${b#*.}',
    '      case "$port" in ""|*[!0-9]*) continue;; esac',
    '      [ "$port" = "$me" ] && continue',
    '      printf "%s\\n" "$open" | grep -q "127\\.0\\.0\\.1:$port " || continue',
    '      now="$now $port.$name"',
    '    done',
    '    if [ "$now" != "$last" ]; then',
    `      echo "${PEERS_MARKER} BEGIN"`,
    `      for e in $now; do echo "${PEERS_MARKER} P \${e%%.*} \${e#*.}"; done`,
    `      echo "${PEERS_MARKER} END"; last="$now"`,
    '    fi',
    `    sleep ${PRESENCE_SECONDS}`,
    '  done ) &',
    'while :; do',
    '  if [ -n "$f" ] && [ -p "$f" ]; then',
    '    link=$(head -c 4096 "$f" | tr -cd "A-Za-z0-9:/?=_-")',
    `    if [ -n "$link" ]; then printf "%s\\n" "$link" | fold -w ${CHUNK} | sed "s/^/${OFFER_MARKER} L /"; echo "${OFFER_MARKER} END"; fi`,
    '  else sleep 3600; fi',
    'done'
  ].join('\n')
}

/**
 * ssh's remote command. base64 keeps every quote and `$` of the script away from both shells;
 * `$n` (set by LOCAL_NAME, safe characters only) is expanded by the local shell on purpose.
 */
export function remoteCommand(myPort: number): string {
  return `echo ${btoa(remoteScript(myPort))} | base64 -d | sh -s $n`
}

/** Remote side of Share: write stdin into the peer's pipe; exit 1 when it has none. */
export function sendScript(peerPort: number): string {
  return [
    `for f in "$HOME/${MAILBOX_DIR}/${peerPort}".*; do`,
    `  [ -p "$f" ] && exec timeout ${SEND_TIMEOUT_SECONDS} dd of="$f" status=none`,
    'done',
    'exit 1'
  ].join('\n')
}

function printed(marker: string): string {
  return marker.replace('peer-', 'peer""-')
}

function sshPrefix(config: BridgeConfig): string {
  const port = config.sshPort === 22 ? '' : ` -p ${config.sshPort}`
  return `ssh -a -x -o BatchMode=yes -o ConnectTimeout=10${port} -- ${config.sshTarget}`
}

/**
 * Creates an access link to this Orca (dialled through the tunnel at myPort) and writes it into
 * the other computer's mailbox. The link travels on stdin, never in a command line.
 */
export function shareCommand(config: BridgeConfig, myPort: number, peerPort: number): string {
  const tag = printed(SHARE_MARKER)
  // \" and \$ survive the local double quotes, so the SSH host decodes and runs the script.
  const remote = `sh -c \\"\\$(echo ${btoa(sendScript(peerPort))} | base64 -d)\\"`
  const script = [
    `out=$(orca pair --address ws://127.0.0.1:${myPort} --json 2>&1)`,
    `link=$(printf "%s\\n" "$out" | grep -o "orca://pair?code=[A-Za-z0-9_=-]*" | head -n 1)`,
    `if [ -z "$link" ]; then printf "%s\\n" "$out" | grep -o "\\"message\\": *\\"[^\\"]*\\"" | head -n 1 | sed "s/^/${tag} ERR /"; else` +
      ` printf "%s\\n" "$link" | ${sshPrefix(config)} "${remote}"; rc=$?;` +
      ` case $rc in 0) echo "${tag} OK";; 1) echo "${tag} ERR offline";; 124) echo "${tag} ERR timeout";; *) echo "${tag} ERR ssh $rc";; esac; fi`,
    `echo "${tag} END"`
  ].join('; ')
  return `sh -c '${script}'`
}

function lastIndexWith(lines: readonly string[], text: string): number {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(text)) return i
  return -1
}

const SHARE_ERRORS: Record<string, string> = {
  offline: 'That computer is not connected. Start Peer Bridge there first.',
  timeout: 'That computer did not pick up the link. Try again in a moment.'
}

export function parseShareOutput(lines: readonly string[]): ShareResult {
  const end = lastIndexWith(lines, `${SHARE_MARKER} END`)
  const answer = lines
    .slice(0, end < 0 ? lines.length : end)
    .filter((line) => line.includes(`${SHARE_MARKER} `))
    .map((line) => line.slice(line.indexOf(SHARE_MARKER) + SHARE_MARKER.length).trim())
    .pop()
  if (answer === 'OK') return { ok: true }
  const error = answer?.startsWith('ERR ') ? answer.slice(4).trim() : ''
  const message = error.match(/"message":\s*"(.*)"$/)?.[1]
  return {
    ok: false,
    error: (SHARE_ERRORS[error] ?? message ?? (error.startsWith('ssh ') ? `ssh failed (exit ${error.slice(4)}).` : error)) ||
      'Sharing did not finish.'
  }
}

/** The newest complete list of computers online, or null before the SSH host sent one. */
export function parsePeers(lines: readonly string[], myPort: number): PeerInfo[] | null {
  const end = lastIndexWith(lines, `${PEERS_MARKER} END`)
  if (end < 0) return null
  const begin = lastIndexWith(lines.slice(0, end), `${PEERS_MARKER} BEGIN`)
  if (begin < 0) return null
  return lines
    .slice(begin + 1, end)
    .filter((line) => line.includes(`${PEERS_MARKER} P `))
    .map((line) => line.slice(line.indexOf(`${PEERS_MARKER} P `) + PEERS_MARKER.length + 3).trim().split(/\s+/))
    .filter(([port, name]) => /^\d{4,5}$/.test(port ?? '') && NAME_PATTERN.test(name ?? ''))
    .map(([port, name]) => ({ port: Number(port), name }))
    .filter((peer) => peer.port >= 1024 && peer.port <= 65535 && peer.port !== myPort)
}

/** The newest complete link another computer sent, or null. */
export function parseOffer(lines: readonly string[]): string | null {
  const end = lastIndexWith(lines, `${OFFER_MARKER} END`)
  if (end < 0) return null
  const parts: string[] = []
  for (let i = end - 1; i >= 0; i--) {
    const line = lines[i]
    const at = line.indexOf(`${OFFER_MARKER} L `)
    if (at < 0) break
    parts.unshift(line.slice(at + OFFER_MARKER.length + 3).trim())
  }
  const link = parts.join('')
  return LINK_PATTERN.test(link) ? link : null
}
