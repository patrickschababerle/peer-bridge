// Saving another computer as a remote Orca server. The worker runs the command in a short-lived
// Orca terminal (Orca puts its own `orca` CLI on the PATH there), reads the marked lines back and
// closes the terminal. Pure functions only, so they are tested without Orca.
//
// Markers are printed as `[peer""-bridge:…]` so the echoed command line never contains them.

export const ADD_MARKER = '[peer-bridge:add]'
export const MAX_LINK_LENGTH = 4096
const LINK_PATTERN = /^orca:\/\/pair\?code=[A-Za-z0-9_-]+={0,2}$/
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,40}$/

export type LinkResult =
  | { readonly ok: true; readonly link: string; readonly port: number }
  | { readonly ok: false; readonly error: string }

export type AddResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

function printed(marker: string): string {
  return marker.replace('peer-', 'peer""-')
}

function finished(lines: readonly string[], marker: string): number {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(`${marker} END`)) return i
  return -1
}

/** True once the command printed its END marker. */
export function isDone(lines: readonly string[], marker: string): boolean {
  return finished(lines, marker) >= 0
}

function decodeEndpoint(link: string): string | null {
  try {
    const code = link.slice(link.indexOf('code=') + 5).replace(/-/g, '+').replace(/_/g, '/')
    const json: unknown = JSON.parse(atob(code + '='.repeat((4 - (code.length % 4)) % 4)))
    const endpoint = (json as { endpoint?: unknown }).endpoint
    return typeof endpoint === 'string' ? endpoint : null
  } catch {
    return null
  }
}

/**
 * Checks a link another computer sent before it reaches a shell: the exact link format, and
 * that it dials one of the computers the SSH host lists as online, through the tunnel.
 */
export function checkLink(raw: string, peerPorts: readonly number[], myPort: number): LinkResult {
  const link = raw.trim()
  if (link.length > MAX_LINK_LENGTH || !LINK_PATTERN.test(link)) {
    return { ok: false, error: 'That is not an Orca pairing link.' }
  }
  const endpoint = decodeEndpoint(link)
  const port = Number(endpoint?.match(/^ws:\/\/127\.0\.0\.1:(\d{4,5})$/)?.[1] ?? NaN)
  if (endpoint === null || !Number.isInteger(port)) return { ok: false, error: 'That pairing link cannot be read.' }
  if (port === myPort) return { ok: false, error: "That is this computer's own link." }
  if (!peerPorts.includes(port)) return { ok: false, error: `That link dials ${endpoint}, which is none of your connected computers.` }
  return { ok: true, link, port }
}

/** Saved name of another computer under Settings → Remote Orca Servers. */
export function peerName(name: string): string {
  return NAME_PATTERN.test(name) ? `peer-${name}` : 'peer-computer'
}

/**
 * Saves the other computer as a remote Orca server, replacing an earlier pairing of the same
 * name. `link` must come from checkLink: its characters are safe inside double quotes.
 */
export function addPeerCommand(link: string, name: string): string {
  const tag = printed(ADD_MARKER)
  const saved = peerName(name)
  const script = [
    `orca environment rm --environment ${saved} --json >/dev/null 2>&1`,
    `out=$(orca environment add --name ${saved} --pairing-code "${link}" --json 2>&1)`,
    `case "$out" in *"\\"ok\\": true"*) echo "${tag} OK";; *) printf "%s\\n" "$out" | grep -o "\\"message\\": *\\"[^\\"]*\\"" | head -n 1 | sed "s/^/${tag} ERR /";; esac`,
    `echo "${tag} END"`
  ].join('; ')
  return `sh -c '${script}'`
}

export function parseAddOutput(lines: readonly string[]): AddResult {
  const end = finished(lines, ADD_MARKER)
  const answers = lines
    .slice(0, end < 0 ? lines.length : end)
    .filter((line) => line.includes(`${ADD_MARKER} `))
    .map((line) => line.slice(line.indexOf(ADD_MARKER) + ADD_MARKER.length).trim())
  if (answers.includes('OK')) return { ok: true }
  const raw = answers.find((answer) => answer.startsWith('ERR '))?.slice(4) ?? ''
  const message = raw.match(/"message":\s*"(.*)"$/)?.[1] ?? raw
  return { ok: false, error: (message || 'Orca did not confirm the pairing.').slice(0, 300) }
}
