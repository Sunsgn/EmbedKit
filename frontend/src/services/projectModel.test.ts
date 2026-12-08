import { describe, expect, it } from 'vitest';
import { createEnvironmentRequirement, createProjectFeature, normalizeEngineeringProject, PROJECT_ENVIRONMENT_REQUIREMENT_LIMIT, PROJECT_FEATURE_LIMIT } from './projectModel';

const legacyProject = () => ({ id: 'project-1', name: '控制器', productModel: '', chipModel: '', description: '旧说明', tags: [], devices: [], createdAt: '', updatedAt: '2026-10-14T00:00:00.000Z' });

describe('project model', () => {
  it('migrates a legacy device project without losing its stable identity', () => {
    expect(normalizeEngineeringProject(legacyProject())).toMatchObject({ schemaVersion: 5, id: 'project-1', description: '旧说明', features: [], environmentRequirements: [], resourceLinks: [], source: { kind: 'manual' }, pathStatus: 'unverified' });
  });

  it('preserves structured features and their explicit confirmation state', () => {
    const feature = { ...createProjectFeature('温度采集'), source: 'external-ai' as const, status: 'confirmed' as const, inputs: ['ADC'], outputs: ['温度'] };
    const result = normalizeEngineeringProject({ ...legacyProject(), features: [feature] });
    expect(result?.features?.[0]).toMatchObject({ name: '温度采集', source: 'external-ai', status: 'confirmed', inputs: ['ADC'], outputs: ['温度'] });
  });

  it('preserves environment requirements and rejects invalid or unbounded collections', () => {
    const requirement = { ...createEnvironmentRequirement('Arm Compiler 6'), capabilityId: 'compiler.arm.ac6', versionRange: '>=6.18' };
    expect(normalizeEngineeringProject({ ...legacyProject(), environmentRequirements: [requirement] })?.environmentRequirements?.[0]).toMatchObject({ capabilityId: 'compiler.arm.ac6', versionRange: '>=6.18' });
    expect(normalizeEngineeringProject({ ...legacyProject(), features: Array(PROJECT_FEATURE_LIMIT + 1).fill({}) })).toBeNull();
    expect(normalizeEngineeringProject({ ...legacyProject(), environmentRequirements: Array(PROJECT_ENVIRONMENT_REQUIREMENT_LIMIT + 1).fill({}) })).toBeNull();
  });

  it('rejects malformed project records instead of silently accepting them', () => {
    expect(normalizeEngineeringProject({ ...legacyProject(), devices: 'legacy data is ignored' })).not.toHaveProperty('devices');
    expect(normalizeEngineeringProject({ ...legacyProject(), features: [{ id: 'missing-name' }] })).toBeNull();
  });

  it('preserves bounded scan evidence while removing an absolute source path', () => {
    const result = normalizeEngineeringProject({ ...legacyProject(), source: { kind: 'local-directory', displayName: 'D:\\secret\\firmware' }, recognition: { projectTypes: [], frameworks: ['FreeRTOS'], ides: [], toolchains: [], buildSystems: [], chipCandidates: [], confidence: 0.8, evidence: [{ category: 'frameworks', value: 'FreeRTOS', path: 'FreeRTOSConfig.h', confidence: 'high', detail: 'marker' }], unknowns: [] }, inventory: { scannedAt: '2026-10-15T00:00:00.000Z', scanMode: 'extended', fileCount: 1, directoryCount: 0, sourceFileCount: 1, configFileCount: 0, artifactCount: 0, maxFiles: 50000, maxDepth: 32, truncated: true, limitReasons: ['depth'], unscannedDirectoryCount: 2, entries: [{ path: 'main.c', kind: 'file', category: 'source', byteLength: 10 }], warnings: [] }, artifacts: [] });
    expect(result?.source?.displayName).toBe('firmware');
    expect(result?.recognition?.evidence[0].path).toBe('FreeRTOSConfig.h');
    expect(result?.inventory).toMatchObject({ scanMode: 'extended', limitReasons: ['depth'], unscannedDirectoryCount: 2 });
  });

  it('rejects unbounded imported scan limit evidence', () => {
    const inventory = { scannedAt: '', fileCount: 0, directoryCount: 0, sourceFileCount: 0, configFileCount: 0, artifactCount: 0, maxFiles: 5000, maxDepth: 12, truncated: true, entries: [], warnings: [], limitReasons: ['depth', 'timeout', 'file-count', 'depth'] };
    expect(normalizeEngineeringProject({ ...legacyProject(), inventory })).toBeNull();
  });

  it('preserves bounded EDA recognition and excluded-directory evidence', () => {
    const recognition = {
      projectTypes: ['电子硬件 / EDA 工程'], frameworks: Array(), ides: Array(), edaTools: ['KiCad'], categoryConfidence: { projectTypes: 1, edaTools: 1 },
      toolchains: Array(), buildSystems: Array(), chipCandidates: Array(), designArtifacts: ['BOM'], confidence: 1,
      evidence: [{ category: 'edaTools', value: 'KiCad', path: 'board/main.kicad_pcb', confidence: 'high', detail: 'marker' }], unknowns: Array(),
    };
    const inventory = {
      scannedAt: '2026-12-08T00:00:00.000Z', fileCount: 2, directoryCount: 1, sourceFileCount: 0, configFileCount: 0,
      designFileCount: 1, bomFileCount: 1, artifactCount: 0, maxFiles: 5000, maxDepth: 12, truncated: false,
      entries: [{ path: 'board/main.kicad_pcb', kind: 'file', category: 'design' }], warnings: Array(),
      excludedDirectoryCount: 1, excludedDirectories: [{ path: '.ai-work', reason: 'AI 工具运行目录' }],
    };
    const scanMetadata = { schemaVersion: 2, scannerVersion: 2, recognitionRuleVersion: 2, adapterVersions: { 'eda.kicad': '1.0.0' }, scanFingerprint: 'a'.repeat(64) };
    const designAnalyses = [{ adapterId: 'eda.kicad', adapterVersion: '1.0.0', path: 'board/main.kicad_pcb', status: 'PASS', kind: 'kicad-pcb', summary: { footprintCount: 12 }, warnings: Array() }];
    const result = normalizeEngineeringProject({ ...legacyProject(), recognition, inventory, scanMetadata, designAnalyses });
    expect(result?.recognition).toMatchObject({ edaTools: ['KiCad'], designArtifacts: ['BOM'], categoryConfidence: { projectTypes: 1, edaTools: 1 } });
    expect(result?.inventory).toMatchObject({ designFileCount: 1, bomFileCount: 1, excludedDirectoryCount: 1, excludedDirectories: [{ path: '.ai-work' }] });
    expect(result?.scanMetadata).toMatchObject({ scannerVersion: 2, recognitionRuleVersion: 2 });
    expect(result?.designAnalyses?.[0]).toMatchObject({ status: 'PASS', summary: { footprintCount: 12 } });
  });

  it('rejects malformed scan metadata and unbounded analysis evidence', () => {
    expect(normalizeEngineeringProject({ ...legacyProject(), scanMetadata: { schemaVersion: 2, scanFingerprint: 'bad' } })).toBeNull();
    expect(normalizeEngineeringProject({ ...legacyProject(), designAnalyses: Array(201).fill({}) })).toBeNull();
  });
});
