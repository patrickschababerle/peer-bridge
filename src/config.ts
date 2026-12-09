// Validates the plugin settings before anything reaches a shell. Every value ends up inside an
// ssh command line, so the rules are strict: plain ports and a host token without spaces,
// quotes, shell metacharacters or a leading dash (which ssh would read as an option).

export interface BridgeConfig {
  readonly sshTarget: string
  readonly sshPort: number
  readonly localOrcaPort: number
  /** 0: automatic, picked once per computer and kept (see worker.ts). */
  readonly publishPort: number
  readonly workspaceId: string
  readonly autoConnect: boolean
  /** Shown to the other computers; empty: this Mac's computer name. */
  readonly computerName: string
}

export type ConfigResult =
  | { readonly ok: true; readonly config: BridgeConfig }
  | { readonly ok: false; readonly errors: readonly string[] }

export const DEFAULTS: Omit<BridgeConfig, 'sshTarget'> = {
  sshPort: 22,
  localOrcaPort: 6768,
  publishPort: 0,
  workspaceId: '',
  autoConnect: false,
  computerName: ''
}

/** Unprivileged ports only on the jump host: ssh can bind them without root. */
const MIN_TUNNEL_PORT = 1024
const MAX_PORT = 65535
const HOST_TOKEN = '[A-Za-z0-9_][A-Za-z0-9._-]*'
const SSH_TARGET = new RegExp(`^(${HOST_TOKEN}@)?${HOST_TOKEN}$`)
const WORKSPACE_ID = /^[A-Za-z0-9._:/@-]*$/
const COMPUTER_NAME = /^[A-Za-z0-9._ -]{0,40}$/
/** Same limits as the settings in orca-plugin.json, enforced here too. */
const MAX_TARGET_LENGTH = 253
const MAX_WORKSPACE_ID_LENGTH = 512

type PortRule = { readonly key: keyof BridgeConfig; readonly label: string; readonly min: number; readonly allowOff: boolean }

const PORT_RULES: readonly PortRule[] = [
  { key: 'sshPort', label: 'SSH port', min: 1, allowOff: false },
  { key: 'localOrcaPort', label: 'Local Orca port', min: 1, allowOff: false },
  { key: 'publishPort', label: 'Port on the SSH host', min: MIN_TUNNEL_PORT, allowOff: true }
]

function pick<T>(raw: Readonly<Record<string, unknown>>, key: string, fallback: T): unknown {
  const value = raw[key]
  return value === undefined || value === null ? fallback : value
}

function portError(rule: PortRule, value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return `${rule.label} must be a whole number.`
  if (rule.allowOff && value === 0) return null
  if (value < rule.min || value > MAX_PORT) {
    const off = rule.allowOff ? ' (or 0 for automatic)' : ''
    return `${rule.label} must be between ${rule.min} and ${MAX_PORT}${off}.`
  }
  return null
}

function targetError(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return 'Set the SSH host (an alias from ~/.ssh/config or user@host).'
  if (value.trim().length > MAX_TARGET_LENGTH) return `SSH host may have at most ${MAX_TARGET_LENGTH} characters.`
  if (!SSH_TARGET.test(value.trim())) return 'SSH host may contain only letters, digits, ".", "_", "-" and one "@".'
  return null
}

function workspaceIdError(value: unknown): string | null {
  if (typeof value !== 'string' || !WORKSPACE_ID.test(value)) return 'Workspace id has unexpected characters.'
  if (value.length > MAX_WORKSPACE_ID_LENGTH) return `Workspace id may have at most ${MAX_WORKSPACE_ID_LENGTH} characters.`
  return null
}

function relationErrors(config: BridgeConfig): string[] {
  const errors: string[] = []
  if (config.publishPort !== 0 && config.publishPort === config.localOrcaPort) {
    errors.push('The port on the SSH host must differ from the local Orca port.')
  }
  return errors
}

export function parseConfig(raw: Readonly<Record<string, unknown>>): ConfigResult {
  const candidate = {
    sshTarget: pick(raw, 'sshTarget', ''),
    ...Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => [key, pick(raw, key, fallback)]))
  } as Record<keyof BridgeConfig, unknown>

  const errors = [
    targetError(candidate.sshTarget),
    ...PORT_RULES.map((rule) => portError(rule, candidate[rule.key])),
    workspaceIdError(candidate.workspaceId),
    typeof candidate.autoConnect === 'boolean' ? null : 'Auto-connect must be on or off.',
    typeof candidate.computerName === 'string' && COMPUTER_NAME.test(candidate.computerName.trim())
      ? null
      : 'Computer name may have up to 40 letters, digits, spaces, ".", "_" and "-".'
  ].filter((error): error is string => error !== null)
  if (errors.length > 0) return { ok: false, errors }

  const config: BridgeConfig = {
    ...(candidate as unknown as BridgeConfig),
    sshTarget: (candidate.sshTarget as string).trim(),
    computerName: (candidate.computerName as string).trim().replace(/ +/g, '-')
  }
  const related = relationErrors(config)
  return related.length > 0 ? { ok: false, errors: related } : { ok: true, config }
}
