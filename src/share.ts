// "Share this Orca" without copying links around. While the tunnel runs, a small POSIX script on
// the SSH host keeps an empty mailbox for this computer: a named pipe at
// ~/.peer-bridge/inbox-<publish port>. A pipe holds nothing at rest; whatever the other computer
// writes goes straight from its ssh session into ours. The same script tells us whether the
// other computer's tunnel is up (its published port listens on the SSH host).
//
// Share: this computer asks its own Orca for an access link (`orca pair`) and writes it into the
// other computer's pipe. The other computer's tunnel terminal prints it, its worker checks it and
// saves this computer as a remote Orca server. Pure functions only, tested without Orca.
import type { BridgeConfig } from './config'

export const PEER_MARKER = '[peer-bridge:peer]'
export const OFFER_MARKER = '[peer-bridge:offer]'
export const SHARE_MARKER = '[peer-bridge:share]'
export const MAILBOX_DIR = '.peer-bridge'
const CHUNK = 40
const SEND_TIMEOUT_SECONDS = 15
const PRESENCE_SECONDS = 3
const LINK_PATTERN = /^orca:\/\/pair\?code=[A-Za-z0-9_-]+={0,2}$/

export type PeerPresence = 'online' | 'offline' | 'unknown'

export type ShareResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

function lastIndexWith(lines: readonly string[], text: string): number {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(text)) return i
  return -1
}

export function inboxPath(port: number): string {
  return `${MAILBOX_DIR}/inbox-${port}`
}

/** The script the SSH host runs for the tunnel's lifetime. Ports are validated integers. */
export function remoteScript(config: BridgeConfig): string {
  const inbox = config.publishPort === 0
    ? ['f=""']
    : [
        `f="$HOME/${inboxPath(config.publishPort)}"`,
        `umask 077; mkdir -p "$HOME/${MAILBOX_DIR}" && rm -f "$f" && mkfifo "$f" || f=""`,
        `trap '[ -n "$f" ] && rm -f "$f"; rmdir "$HOME/${MAILBOX_DIR}" 2>/dev/null' EXIT`
      ]
  const presence = config.peerPort === 0
    ? []
    : [
        `( last=""; while :; do if ss -ltnH 2>/dev/null | grep -q "127\\.0\\.0\\.1:${config.peerPort} "; then s=online; else s=offline; fi;` +
          ` if [ "$s" != "$last" ]; then echo "${PEER_MARKER} $s"; last="$s"; fi; sleep ${PRESENCE_SECONDS}; done ) &`
      ]
  return [
    ...inbox,
    `trap 'exit 0' HUP INT TERM`,
    ...presence,
    'while :; do',
    '  if [ -n "$f" ] && [ -p "$f" ]; then',
    '    link=$(head -c 4096 "$f" | tr -cd "A-Za-z0-9:/?=_-")',
    `    if [ -n "$link" ]; then printf "%s\\n" "$link" | fold -w ${CHUNK} | sed "s/^/${OFFER_MARKER} L /"; echo "${OFFER_MARKER} END"; fi`,
    '  else sleep 3600; fi',
    'done'
  ].join('\n')
}

/** Sent as ssh's remote command: base64 keeps every quote and `$` away from both shells. */
export function remoteCommand(config: BridgeConfig): string {
  return `echo ${btoa(remoteScript(config))} | base64 -d | sh`
}

function printed(marker: string): string {
  return marker.replace('peer-', 'peer""-')
}

function sshPrefix(config: BridgeConfig): string {
  const port = config.sshPort === 22 ? '' : ` -p ${config.sshPort}`
  return `ssh -a -x -o BatchMode=yes -o ConnectTimeout=10${port} -- ${config.sshTarget}`
}

/**
 * Creates an access link to this Orca (dialled through the tunnel) and writes it into the other
 * computer's mailbox. Exit 1: no mailbox (its tunnel is down); 124: nobody read it in time.
 */
export function shareCommand(config: BridgeConfig): string {
  const tag = printed(SHARE_MARKER)
  const inbox = inboxPath(config.peerPort)
  const remote = `test -p ${inbox} && timeout ${SEND_TIMEOUT_SECONDS} dd of=${inbox} status=none`
  const script = [
    `out=$(orca pair --address ws://127.0.0.1:${config.publishPort} --json 2>&1)`,
    `link=$(printf "%s\\n" "$out" | grep -o "orca://pair?code=[A-Za-z0-9_=-]*" | head -n 1)`,
    `if [ -z "$link" ]; then printf "%s\\n" "$out" | grep -o "\\"message\\": *\\"[^\\"]*\\"" | head -n 1 | sed "s/^/${tag} ERR /"; else` +
      ` printf "%s\\n" "$link" | ${sshPrefix(config)} "${remote}"; rc=$?;` +
      ` case $rc in 0) echo "${tag} OK";; 1) echo "${tag} ERR offline";; 124) echo "${tag} ERR timeout";; *) echo "${tag} ERR ssh $rc";; esac; fi`,
    `echo "${tag} END"`
  ].join('; ')
  return `sh -c '${script}'`
}

const SHARE_ERRORS: Record<string, string> = {
  offline: 'The other computer is not connected. Start Peer Bridge there first.',
  timeout: 'The other computer did not pick up the link. Try again in a moment.'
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

/** The newest presence line the SSH host printed. */
export function parsePresence(lines: readonly string[]): PeerPresence {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.includes(PEER_MARKER)) continue
    const value = line.slice(line.indexOf(PEER_MARKER) + PEER_MARKER.length).trim()
    if (value === 'online' || value === 'offline') return value
  }
  return 'unknown'
}

/** The newest complete link the other computer sent, or null. */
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
