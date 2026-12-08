import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROJECT_SCAN_LIMITS, PROJECT_SCAN_PROFILES, scanProjectDirectory } from './project-scanner.js';
import { PROJECT_RECOGNITION_LIMITS } from './project-recognition-adapters.js';

const withProject = async (files, callback) => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-adapter-'));
  try {
    await Promise.all(Object.entries(files).map(([name, content]) => writeFile(join(root, name), content)));
    await callback(root);
  } finally { await rm(root, { recursive: true, force: true }); }
};

test('recognizes a non-FreeRTOS project from explicit RT-Thread evidence', async () => {
  await withProject({ 'rtconfig.h': '#define RT_THREAD_PRIORITY_MAX 32', 'main.c': 'int main(void){}' }, async root => {
    const result = await scanProjectDirectory(root);
    assert.deepEqual(result.recognition.frameworks, ['RT-Thread']);
    assert.ok(result.recognition.evidence.some(item => item.path === 'rtconfig.h' && item.confidence === 'high'));
  });
});

test('unknown source projects degrade without guessing a chip, IDE, toolchain or RTOS', async () => {
  await withProject({ 'application.zig': 'pub fn main() void {}' }, async root => {
    const result = await scanProjectDirectory(root);
    assert.deepEqual(result.recognition.projectTypes, ['通用嵌入式源码工程']);
    assert.deepEqual(result.recognition.frameworks, []);
    assert.deepEqual(result.recognition.chipCandidates, []);
    assert.ok(result.recognition.unknowns.includes('框架/RTOS未识别'));
    assert.ok(result.recognition.unknowns.includes('芯片型号未识别'));
  });
});

test('uses fixed standard and extended profiles instead of accepting unbounded traversal', async () => {
  await withProject({ 'main.c': '' }, async root => {
    const result = await scanProjectDirectory(root, { maxFiles: Number.MAX_SAFE_INTEGER, maxDepth: Number.MAX_SAFE_INTEGER });
    assert.equal(result.inventory.maxFiles, PROJECT_SCAN_PROFILES.standard.maxFiles);
    assert.equal(result.inventory.maxDepth, PROJECT_SCAN_PROFILES.standard.maxDepth);
    const extended = await scanProjectDirectory(root, { scanMode: 'extended', maxFiles: Number.MAX_SAFE_INTEGER, maxDepth: Number.MAX_SAFE_INTEGER });
    assert.equal(extended.inventory.maxFiles, PROJECT_SCAN_LIMITS.maxFiles);
    assert.equal(extended.inventory.maxDepth, PROJECT_SCAN_LIMITS.maxDepth);
    assert.equal(extended.inventory.scanMode, 'extended');
  });
});

test('does not report truncation when a complete tree exactly matches the file limit', async () => {
  await withProject({ 'a.c': '', 'b.c': '' }, async root => {
    const result = await scanProjectDirectory(root, { maxFiles: 2 });
    assert.equal(result.inventory.fileCount, 2);
    assert.equal(result.inventory.truncated, false);
    assert.deepEqual(result.inventory.limitReasons, []);
  });
});

test('excludes AI runtime directories and reports why they were not inventoried', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-runtime-'));
  try {
    await mkdir(join(root, '.ai-work'));
    await mkdir(join(root, '.ai'));
    await mkdir(join(root, '.ai-engineering'));
    await writeFile(join(root, '.ai-work', 'generated.c'), 'must not affect recognition');
    await writeFile(join(root, '.ai', 'MERGED_CONSTRAINTS.md'), '# rules');
    await writeFile(join(root, '.ai-engineering', 'RULES_INDEX.md'), '# index');
    await writeFile(join(root, 'main.c'), 'int main(void){}');

    const result = await scanProjectDirectory(root);

    assert.equal(result.inventory.fileCount, 1);
    assert.equal(result.inventory.directoryCount, 0);
    assert.equal(result.inventory.excludedDirectoryCount, 3);
    assert.deepEqual(result.inventory.excludedDirectories.map(item => item.path), ['.ai', '.ai-engineering', '.ai-work']);
    assert.ok(result.inventory.excludedDirectories.every(item => item.reason.startsWith('AI ')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('recognizes KiCad, Altium and BOM evidence without guessing a firmware platform', async () => {
  await withProject({
    'controller.kicad_pro': '',
    'controller.kicad_pcb': '',
    'legacy.PrjPcb': '',
    'legacy.SchDoc': '',
    'controller_BOM.xlsx': '',
  }, async root => {
    const result = await scanProjectDirectory(root);

    assert.deepEqual(result.recognition.projectTypes, ['电子硬件 / EDA 工程']);
    assert.deepEqual(result.recognition.edaTools, ['KiCad', 'Altium Designer']);
    assert.deepEqual(result.recognition.designArtifacts, ['BOM']);
    assert.equal(result.inventory.designFileCount, 4);
    assert.equal(result.inventory.bomFileCount, 1);
    assert.equal(result.inventory.sourceFileCount, 0);
    assert.ok(result.recognition.evidence.some(item => item.category === 'edaTools' && item.path === 'controller.kicad_pro' && item.confidence === 'high'));
    assert.ok(result.recognition.evidence.some(item => item.category === 'designArtifacts' && item.path === 'controller_BOM.xlsx' && item.confidence === 'medium'));
    assert.ok(result.recognition.unknowns.includes('框架/RTOS未识别'));
    assert.equal(result.recognition.categoryConfidence.edaTools, 1);
    assert.match(result.scanFingerprint, /^[a-f0-9]{64}$/);
    assert.equal(result.adapterVersions['eda.kicad'], '1.0.0');
    assert.ok(result.analyses.some(item => item.adapterId === 'eda.altium' && item.status === 'UNAVAILABLE'));
  });
});

test('bounds EDA content analysis while retaining file classification', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-eda-limit-'));
  try {
    await Promise.all(Array.from({ length: PROJECT_RECOGNITION_LIMITS.maxAnalysisFiles + 1 }, (_, index) => writeFile(join(root, `board-${index}.kicad_pcb`), '(kicad_pcb)')));
    const result = await scanProjectDirectory(root);
    assert.equal(result.inventory.designFileCount, PROJECT_RECOGNITION_LIMITS.maxAnalysisFiles + 1);
    assert.equal(result.analyses.length, PROJECT_RECOGNITION_LIMITS.maxAnalysisFiles);
    assert.ok(result.inventory.warnings.some(item => item.includes('仅保留前述有界分析结果')));
  } finally { await rm(root, { recursive: true, force: true }); }
});
