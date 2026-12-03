import type { ProjectArtifactSummary, ProjectInventory, ProjectRecognition } from '../types/product';
import { agentRequest } from './agentClient';
import { agentPaths } from '../application/agent/routes';

export interface ProjectScanResult {
  schemaVersion: 1;
  rootName: string;
  durationMs: number;
  recognition: ProjectRecognition;
  inventory: ProjectInventory;
  artifacts: ProjectArtifactSummary[];
}

export type ProjectScanMode = 'standard' | 'extended';

export function scanSelectedProject(selectionId: string, scanMode: ProjectScanMode = 'standard') {
  return agentRequest<ProjectScanResult>(agentPaths.projectScan, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selectionId, scanMode }),
  }, scanMode === 'extended' ? 45_000 : 20_000);
}
