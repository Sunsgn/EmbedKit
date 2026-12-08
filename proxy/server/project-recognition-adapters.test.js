import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecognitionAdapterRegistry, PROJECT_RECOGNITION_LIMITS, projectRecognitionAdapters } from './project-recognition-adapters.js';

async function inspectFile(name, content) {
  const root = await mkdtemp(join(tmpdir(), 'embedkit-recognition-adapter-'));
  try {
    const absolutePath = join(root, name); await writeFile(absolutePath, content);
    return await projectRecognitionAdapters.inspect({ absolutePath, relativePath: `board/${name}`, name, extension: name.toLowerCase().slice(name.lastIndexOf('.')), byteLength: Buffer.byteLength(content) });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('parses bounded KiCad PCB evidence deterministically', async () => {
  const inspected = await inspectFile('main.kicad_pcb', '(kicad_pcb (footprint "R") (segment) (segment) (via) (gr_line (layer "Edge.Cuts")))');
  assert.equal(inspected.category, 'design');
  assert.equal(inspected.analysis.status, 'PASS');
  assert.deepEqual(inspected.analysis.summary, { format: 'kicad-pcb', footprintCount: 1, segmentCount: 2, viaCount: 1, edgePrimitiveCount: 1 });
});

test('recognizes CSV BOM from verified headers without relying on its file name', async () => {
  const inspected = await inspectFile('components.csv', '位号,制造商料号,数量,封装\nR1,RC0603,1,0603\nR1,,0,0603\n');
  assert.equal(inspected.category, 'bom');
  assert.equal(inspected.analysis.status, 'PASS');
  assert.equal(inspected.analysis.summary.rowCount, 2);
  assert.equal(inspected.analysis.summary.duplicateReferenceCount, 1);
  assert.equal(inspected.analysis.summary.missingPartNumber, 1);
  assert.equal(inspected.analysis.summary.invalidQuantity, 1);
});

test('degrades unsupported Altium and XLSX contents without claiming they were parsed', async () => {
  const altium = await inspectFile('main.PcbDoc', Buffer.from([1, 2, 3]));
  const workbook = await inspectFile('物料清单.xlsx', Buffer.from([0x50, 0x4b]));
  assert.equal(altium.analysis.status, 'UNAVAILABLE');
  assert.equal(workbook.analysis.status, 'UNAVAILABLE');
  assert.match(workbook.analysis.warnings[0], /未启用 XLS\/XLSX/);
});

test('rejects duplicate adapters and enforces text file size before reading', async () => {
  const adapter = { id: 'duplicate', version: '1.0.0', extensions: Array(), inspect: async () => null };
  assert.throws(() => createRecognitionAdapterRegistry([adapter, adapter]), /Invalid or duplicate/);
  const root = await mkdtemp(join(tmpdir(), 'embedkit-recognition-limit-'));
  try {
    const absolutePath = join(root, 'large.kicad_pcb'); await writeFile(absolutePath, 'small');
    const inspected = await projectRecognitionAdapters.inspect({ absolutePath, relativePath: 'large.kicad_pcb', name: 'large.kicad_pcb', extension: '.kicad_pcb', byteLength: PROJECT_RECOGNITION_LIMITS.maxTextFileBytes + 1 });
    assert.equal(inspected.analysis.status, 'FAIL');
    assert.match(inspected.analysis.warnings[0], /解析上限/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
