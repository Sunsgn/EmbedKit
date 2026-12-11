import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectScanner, PROJECT_SCAN_LIMITS, PROJECT_SCAN_PROFILES, scanProjectDirectory } from './project-scanner.js';

const withProject = async (files, callback) => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-access-inventory-'));
  try {
    await Promise.all(Object.entries(files).map(([name, content]) => writeFile(join(root, name), content)));
    await callback(root);
  } finally { await rm(root, { recursive: true, force: true }); }
};

test('returns a bounded access inventory without professional recognition', async () => {
  await withProject({
    'rtconfig.h': '#define RT_THREAD_PRIORITY_MAX 32',
    'main.c': 'int main(void){}',
    'board.kicad_pcb': '(malformed professional input)',
    'controller_BOM.csv': 'Reference,MPN\nR1,ABC',
  }, async root => {
    const result = await scanProjectDirectory(root);
    assert.equal(result.schemaVersion, 3);
    assert.equal(result.scanPurpose, 'project-access-inventory');
    assert.equal(result.inventory.fileCount, 4);
    assert.equal(result.inventory.sourceFileCount, 1);
    assert.equal(result.inventory.configFileCount, 1);
    assert.match(result.sourceFingerprint, /^[a-f0-9]{64}$/);
    assert.equal(result.inventory.entries.find(item => item.path === 'board.kicad_pcb').category, 'other');
    assert.equal(result.inventory.entries.find(item => item.path === 'controller_BOM.csv').category, 'other');
    assert.equal(Object.hasOwn(result, 'recognition'), false);
    assert.equal(Object.hasOwn(result, 'analyses'), false);
  });
});

test('keeps the source fingerprint stable until an inventoried file changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-fingerprint-'));
  try {
    const source = join(root, 'main.c');
    await writeFile(source, 'int main(void){return 0;}');
    const first = await scanProjectDirectory(root);
    const second = await scanProjectDirectory(root);
    assert.equal(second.sourceFingerprint, first.sourceFingerprint);
    await new Promise(resolve => setTimeout(resolve, 10));
    await writeFile(source, 'int main(void){return 1;}');
    const changed = await scanProjectDirectory(root);
    assert.notEqual(changed.sourceFingerprint, first.sourceFingerprint);
  } finally { await rm(root, { recursive: true, force: true }); }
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
    assert.equal(PROJECT_SCAN_PROFILES.extended.timeoutMs, 120_000);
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
    await writeFile(join(root, '.ai-work', 'generated.c'), 'must not affect inventory');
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

test('excludes Git worktree containers instead of scanning duplicate project copies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-worktrees-'));
  try {
    await mkdir(join(root, '.worktrees', 'review-copy'), { recursive: true });
    await writeFile(join(root, '.worktrees', 'review-copy', 'duplicate.c'), 'must not affect inventory');
    await writeFile(join(root, 'main.c'), 'int main(void){}');

    const result = await scanProjectDirectory(root);

    assert.equal(result.inventory.fileCount, 1);
    assert.equal(result.inventory.directoryCount, 0);
    assert.deepEqual(result.inventory.excludedDirectories, [{ path: '.worktrees', reason: 'Git 工作树容器' }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('keeps deterministic entry and fingerprint ordering while reading file metadata concurrently', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-concurrent-'));
  try {
    await Promise.all(Array.from({ length: 40 }, (_, index) => writeFile(join(root, `${String(index).padStart(2, '0')}.c`), String(index))));

    const first = await scanProjectDirectory(root);
    const second = await scanProjectDirectory(root);

    assert.equal(first.inventory.fileCount, 40);
    assert.deepEqual(second.inventory.entries, first.inventory.entries);
    assert.equal(second.sourceFingerprint, first.sourceFingerprint);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('reads bounded directory batches concurrently so slow directory I/O completes within the scan budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-slow-directories-'));
  try {
    await Promise.all(Array.from({ length: 24 }, async (_, index) => {
      const directory = join(root, `module-${String(index).padStart(2, '0')}`);
      await mkdir(directory);
      await writeFile(join(directory, 'main.c'), String(index));
    }));
    const scan = createProjectScanner({
      readdir: async (...args) => { await new Promise(resolve => setTimeout(resolve, 20)); return readdir(...args); },
      timeoutMsByMode: { standard: 150 },
    });

    const result = await scan(root);

    assert.equal(result.inventory.fileCount, 24);
    assert.equal(result.inventory.truncated, false);
    assert.equal(result.inventory.unscannedDirectoryCount, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('completes hundreds of slow directories with bounded extended-scan concurrency', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-large-slow-tree-'));
  try {
    await Promise.all(Array.from({ length: 96 }, async (_, index) => {
      const directory = join(root, `module-${String(index).padStart(3, '0')}`);
      await mkdir(directory);
      await writeFile(join(directory, 'main.c'), String(index));
    }));
    const scan = createProjectScanner({
      readdir: async (...args) => { await new Promise(resolve => setTimeout(resolve, 15)); return readdir(...args); },
      timeoutMsByMode: { extended: 180 },
    });

    const result = await scan(root, { scanMode: 'extended' });

    assert.equal(result.inventory.fileCount, 96);
    assert.equal(result.inventory.directoryCount, 96);
    assert.equal(result.inventory.truncated, false);
    assert.equal(result.inventory.unscannedDirectoryCount, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('keeps bounded partial evidence when even concurrent directory reads exceed the deadline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-scanner-timeout-evidence-'));
  try {
    await Promise.all(Array.from({ length: 16 }, async (_, index) => {
      const directory = join(root, `module-${String(index).padStart(2, '0')}`);
      await mkdir(directory);
      await writeFile(join(directory, 'main.c'), String(index));
    }));
    const scan = createProjectScanner({
      readdir: async (...args) => { await new Promise(resolve => setTimeout(resolve, 50)); return readdir(...args); },
      timeoutMsByMode: { standard: 80 },
    });

    const result = await scan(root);

    assert.equal(result.inventory.truncated, true);
    assert.deepEqual(result.inventory.limitReasons, ['timeout']);
    assert.equal(result.inventory.directoryCount, 16);
    assert.equal(result.inventory.unscannedDirectoryCount, 16);
    assert.match(result.inventory.warnings.join('\n'), /扫描超过 80 ms，已停止并保留当前结果/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
