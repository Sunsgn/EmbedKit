import type { ProjectArtifactSummary, ProjectDesignAnalysis, ProjectInventory, ProjectRecognition, ProjectScanMetadata } from '../types/product';
import { agentRequest } from './agentClient';
import { agentPaths } from '../application/agent/routes';

export const CURRENT_PROJECT_SCANNER_VERSION = 2;

export interface ProjectScanResult {
  schemaVersion: 1 | 2;
  scannerVersion?: number;
  recognitionRuleVersion?: number;
  adapterVersions?: Record<string, string>;
  scanFingerprint?: string;
  rootName: string;
  durationMs: number;
  recognition: ProjectRecognition;
  inventory: ProjectInventory;
  analyses?: Array<ProjectDesignAnalysis>;
  artifacts: ProjectArtifactSummary[];
}

export function toProjectScanMetadata(result: ProjectScanResult): ProjectScanMetadata | undefined {
  if (result.schemaVersion !== 2 || result.scannerVersion === undefined || result.recognitionRuleVersion === undefined || !result.adapterVersions || !result.scanFingerprint) return undefined;
  return { schemaVersion: 2, scannerVersion: result.scannerVersion, recognitionRuleVersion: result.recognitionRuleVersion, adapterVersions: result.adapterVersions, scanFingerprint: result.scanFingerprint };
}

export type ProjectScanMode = 'standard' | 'extended';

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
  }, scanMode === 'extended' ? 45_000 : 20_000);
}

export function createProjectBinding(selectionId: string) {
  return agentRequest<AgentProjectBinding>(agentPaths.projectBindings, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectionId }),
  });
}

export function scanBoundProject(bindingId: string, scanMode: ProjectScanMode = 'standard') {
  return agentRequest<ProjectScanResult>(agentPaths.projectScan, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bindingId, scanMode }),
  }, scanMode === 'extended' ? 45_000 : 20_000);
}

export function revokeProjectBinding(bindingId: string) {
  return agentRequest<{ revoked: boolean }>(agentPaths.projectBinding(bindingId), { method: 'DELETE' });
}
