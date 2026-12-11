import type { ProjectArtifactSummary, ProjectDesignAnalysis, ProjectInventory, ProjectRecognition } from '../types/product';
import { agentRequest } from './agentClient';
import { agentPaths } from '../application/agent/routes';

export interface ProjectScanResult {
  schemaVersion: 1 | 2 | 3;
  scanPurpose?: 'project-access-inventory';
  /** Legacy Agent fields retained only for wire compatibility. */
  scannerVersion?: number;
  recognitionRuleVersion?: number;
  adapterVersions?: Record<string, string>;
  scanFingerprint?: string;
  sourceFingerprint?: string;
  fingerprintBasis?: 'relative-path-size-mtime';
  rootName: string;
  durationMs: number;
  recognition?: ProjectRecognition;
  inventory: ProjectInventory;
  analyses?: Array<ProjectDesignAnalysis>;
  artifacts: ProjectArtifactSummary[];
}

export type ProjectScanMode = 'standard' | 'extended';
export const PROJECT_SCAN_REQUEST_TIMEOUT_MS = Object.freeze({ standard: 20_000, extended: 135_000 });

export interface AgentProjectBinding {
  schemaVersion: 1;
  bindingId: string;
  displayName: string;
  verifiedAt: string;
}

export function scanSelectedProject(selectionId: string, scanMode: ProjectScanMode = 'standard') {
  return agentRequest<ProjectScanResult>(agentPaths.projectScan, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selectionId, scanMode }),
  }, PROJECT_SCAN_REQUEST_TIMEOUT_MS[scanMode]);
}

export function createProjectBinding(selectionId: string) {
  return agentRequest<AgentProjectBinding>(agentPaths.projectBindings, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId }),
  });
}

export function scanBoundProject(bindingId: string, scanMode: ProjectScanMode = 'standard') {
  return agentRequest<ProjectScanResult>(agentPaths.projectScan, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bindingId, scanMode }),
  }, PROJECT_SCAN_REQUEST_TIMEOUT_MS[scanMode]);
}

export function revokeProjectBinding(bindingId: string) {
  return agentRequest<{ revoked: boolean }>(agentPaths.projectBinding(bindingId), { method: 'DELETE' });
}
