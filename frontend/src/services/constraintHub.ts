import { AGENT_ROUTES } from '../../../contracts/agent-api.js';
import { requestAgentRoute } from './agentClient';

export interface ConstraintPackageStatus {
  schemaVersion: 1;
  state: 'ready' | 'read-only-recovery' | 'unavailable';
  releaseCount: number;
  activeRuntimeBundleSha256: string | null;
  releases: Array<{ packageId: string; packageVersion: string; runtimeBundleSha256: string; rollbackRuntimeBundleSha256: string; signingKeyId: string; importedAt: string }>;
  error?: { code: string };
}

export interface ConstraintHubStatus {
  schemaVersion: 1;
  available: boolean;
  enabled: boolean;
  mode: string;
  readOnly: boolean;
  formalRelease: boolean;
  projectWrites: boolean;
  health: string;
  packageStore: ConstraintPackageStatus;
}

export function getConstraintHubStatus() {
  return requestAgentRoute<ConstraintHubStatus>(AGENT_ROUTES.constraintHubStatus);
}
