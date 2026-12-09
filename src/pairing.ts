// One-time pairing without a terminal by hand. The worker runs these commands in a short-lived
// Orca terminal (Orca puts its own `orca` CLI on the PATH there), reads the marked lines back and
// closes the terminal. Pure functions only, so they are tested without Orca.
//
// Markers are printed as `[peer""-bridge:…]` so the echoed command line never contains them,
// and the link comes back in short chunks so terminal line wrapping cannot break it.

export const LINK_MARKER = '[peer-bridge:pair]'
export const ADD_MARKER = '[peer-bridge:add]'
export const MAX_LINK_LENGTH = 4096
const CHUNK = 40
const LINK_PATTERN = /^orca:\/\/pair\?code=[A-Za-z0-9_-]+={0,2}$/

export type LinkResult =
  | { readonly ok: true; readonly link: string }
  | { readonly ok: false; readonly error: string }

export type AddResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

function printed(marker: string): string {
  return marker.replace('peer-', 'peer""-')
}

function finished(lines: readonly string[], marker: string): number {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(`${marker} END`)) return i
  return -1
}

function tagged(lines: readonly string[], marker: string, tag: string): string[] {
  const end = finished(lines, marker)
  const prefix = `${marker} ${tag}`
  return lines
    .slice(0, end < 0 ? lines.length : end)
    .filter((line) => line.includes(prefix))
    .map((line) => line.slice(line.indexOf(prefix) + prefix.length).trim())
}

/** True once the command printed its END marker. */
export function isDone(lines: readonly string[], marker: string): boolean {
  return finished(lines, marker) >= 0
}

/** Messages Orca's CLI returned in JSON, `"message": "…"` → `…`. */
function cliError(lines: readonly string[], marker: string, fallback: string): string {
  const raw = tagged(lines, marker, 'ERR')[0]
  const match = raw?.match(/"message":\s*"(.*)"$/)
  return (match ? match[1] : raw || fallback).slice(0, 300)
}

/** Asks this computer's Orca for an access link that dials ws://127.0.0.1:<publishPort>. */
export function createLinkCommand(publishPort: number): string {
  const tag = printed(LINK_MARKER)
  const script = [
    `out=$(orca pair --address ws://127.0.0.1:${publishPort} --json 2>&1)`,
    `printf "%s\\n" "$out" | grep -o "orca://pair?code=[A-Za-z0-9_=-]*" | head -n 1 | fold -w ${CHUNK} | sed "s/^/${tag} L /"`,
    `printf "%s\\n" "$out" | grep -o "\\"message\\": *\\"[^\\"]*\\"" | head -n 1 | sed "s/^/${tag} ERR /"`,
    `echo "${tag} END"`
  ].join('; ')
  return `sh -c '${script}'`
}

export function parseLinkOutput(lines: readonly string[]): LinkResult {
  const link = tagged(lines, LINK_MARKER, 'L').join('')
  if (LINK_PATTERN.test(link)) return { ok: true, link }
  return { ok: false, error: cliError(lines, LINK_MARKER, 'Orca printed no pairing link.') }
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
 * Checks a pasted link before it reaches a shell: the exact link format, and that it dials the
 * other computer through the tunnel rather than this computer or some LAN address.
 */
export function checkPastedLink(raw: string, peerPort: number, publishPort: number): LinkResult {
  const link = raw.trim()
  if (link === '') return { ok: false, error: 'Paste the link from the other computer first.' }
  if (link.length > MAX_LINK_LENGTH || !LINK_PATTERN.test(link)) {
    return { ok: false, error: 'That is not an Orca pairing link (it starts with orca://pair?code=).' }
  }
  const endpoint = decodeEndpoint(link)
  if (endpoint === null) return { ok: false, error: 'That pairing link cannot be read.' }
  if (endpoint === `ws://127.0.0.1:${publishPort}`) {
    return { ok: false, error: "That is this computer's own link. Paste it on the other computer." }
  }
  if (endpoint !== `ws://127.0.0.1:${peerPort}`) {
    return {
      ok: false,
      error: `That link dials ${endpoint}, but the other computer answers here at ws://127.0.0.1:${peerPort}. Create the link with Peer Bridge on the other computer.`
    }
  }
  return { ok: true, link }
}

/** Saved name of the other computer under Settings → Remote Orca Servers. */
export function peerName(peerPort: number): string {
  return `peer-bridge-${peerPort}`
}

/**
 * Saves the other computer as a remote Orca server, replacing an earlier pairing of the same
 * name. `link` must come from checkPastedLink: its characters are safe inside double quotes.
 */
export function addPeerCommand(link: string, peerPort: number): string {
  const tag = printed(ADD_MARKER)
  const name = peerName(peerPort)
  const script = [
    `orca environment rm --environment ${name} --json >/dev/null 2>&1`,
    `out=$(orca environment add --name ${name} --pairing-code "${link}" --json 2>&1)`,
    `case "$out" in *"\\"ok\\": true"*) echo "${tag} OK";; *) printf "%s\\n" "$out" | grep -o "\\"message\\": *\\"[^\\"]*\\"" | head -n 1 | sed "s/^/${tag} ERR /";; esac`,
    `echo "${tag} END"`
  ].join('; ')
  return `sh -c '${script}'`
}

export function parseAddOutput(lines: readonly string[]): AddResult {
  if (tagged(lines, ADD_MARKER, 'OK').length > 0) return { ok: true }
  return { ok: false, error: cliError(lines, ADD_MARKER, 'Orca did not confirm the pairing.') }
}
