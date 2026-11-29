import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRepresentativeCandidate } from '../migration/build-representative.mjs';
import { createConstraintService } from './constraint-service.mjs';
import { loadConstraintRuntimeBundle } from './package-loader.mjs';

const runtimeDirectory = dirname(fileURLToPath(import.meta.url));
const fullMapPath = resolve(runtimeDirectory, '../migration/full-rule-map.json');

export async function createCandidatePreview(authorityRoot, options = {}) {
  if (typeof authorityRoot !== 'string' || !authorityRoot.trim()) throw new Error('An authoritative constraint root is required');
  const temporaryRoot = await mkdtemp(join(resolve(options.temporaryParent || tmpdir()), 'embedkit-constraint-preview-'));
  let cleaned = false;
  try {
    const report = await buildRepresentativeCandidate({ authorityRoot: resolve(authorityRoot), outputDir: temporaryRoot, mapPath: options.mapPath });
    const bundle = await loadConstraintRuntimeBundle(resolve(temporaryRoot, 'runtime'));
    if (!bundle.knowledgeIndex.rules.length || bundle.knowledgeIndex.rules.some(rule => rule.status !== 'candidate')) throw new Error('Representative preview requires a candidate-only runtime bundle');
    const previewKnowledgeIndex = {
      ...bundle.knowledgeIndex,
      rules: bundle.knowledgeIndex.rules.map(rule => ({ ...rule, status: 'published' })),
    };
    const service = createConstraintService({
      manifest: bundle.manifest,
      knowledgeIndex: previewKnowledgeIndex,
      ruleCards: bundle.ruleCards,
      routingProfile: bundle.routingProfile,
      ...options.serviceOptions,
    });
    return Object.freeze({
      service,
      boundary: Object.freeze({
        mode: options.mode || 'representative-preview',
        readOnly: true,
        formalRelease: false,
        candidateRuleCount: report.candidate.ruleCount,
        authoritativeFileCount: report.baseline.fileCount,
        authoritativeMarkdownCount: report.baseline.markdownCount,
        baselineAggregateSha256: report.baseline.aggregateSha256,
      }),
      async cleanup() {
        if (cleaned) return;
        cleaned = true;
        await rm(temporaryRoot, { recursive: true, force: true });
      },
    });
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export function createRepresentativePreview(authorityRoot, options = {}) {
  return createCandidatePreview(authorityRoot, { ...options, mode: 'representative-preview' });
}

export function createFullCandidatePreview(authorityRoot, options = {}) {
  return createCandidatePreview(authorityRoot, { ...options, mode: 'full-candidate-preview', mapPath: options.mapPath || fullMapPath });
}
