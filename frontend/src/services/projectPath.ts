import { AGENT_ROUTES } from '../../../contracts/agent-api.js'
import { requestAgentRoute } from './agentClient'

export function openProjectPath(bindingId: string) {
  return requestAgentRoute<{ opened: boolean }>(AGENT_ROUTES.projectPathOpen, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bindingId }),
  })
}
