// `orca plugin check` renders the panel once per scenario, each with the real worker on a fresh host.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  unconfigured: {},
  configured: {
    settings: { sshTarget: 'my-server' },
    results: {
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: [] },
      'statusBar.update': { ok: true }
    }
  }
})
