// Runs one short command in a background Orca terminal, waits for its END marker, returns the
// output and always closes the terminal again (pairing links must not linger in scrollback).
import type { OrcaWorkerApi } from 'orca/worker'
import { isDone } from './pairing'

const POLL_MS = 400
const TIMEOUT_MS = 30000
const READ_LINES = 200

export interface RunRequest {
  readonly workspaceId: string
  readonly title: string
  readonly command: string
  readonly marker: string
}

export interface RunTiming {
  readonly pollMs?: number
  readonly timeoutMs?: number
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export async function runOnce(orca: OrcaWorkerApi, request: RunRequest, timing: RunTiming = {}): Promise<string[]> {
  const pollMs = timing.pollMs ?? POLL_MS
  const deadline = Date.now() + (timing.timeoutMs ?? TIMEOUT_MS)
  const { terminalId } = await orca.host.call('terminal.create', {
    workspaceId: request.workspaceId,
    title: request.title,
    command: request.command
  })
  try {
    while (Date.now() < deadline) {
      await pause(pollMs)
      const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: READ_LINES })
      if (isDone(lines, request.marker)) return lines
    }
    throw new Error('Orca did not answer in time. Try again.')
  } finally {
    try {
      await orca.host.call('terminal.close', { terminalId })
    } catch (error: unknown) {
      orca.log(`closing helper terminal ${terminalId} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
