import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inventoryDirectory } from '../compiler/index.mjs';

const rootIndex = process.argv.indexOf('--root');
if (rootIndex < 0 || !process.argv[rootIndex + 1]) {
  process.stderr.write('Usage: node migration/verify-baseline.mjs --root <authoritative-package>\n');
  process.exitCode = 2;
} else {
  const baseline = JSON.parse(await readFile(new URL('./authoritative-baseline.json', import.meta.url), 'utf8'));
  const inventory = await inventoryDirectory(resolve(process.argv[rootIndex + 1]));
  const errors = [];
  for (const key of ['fileCount', 'markdownCount', 'aggregateSha256']) {
    if (inventory[key] !== baseline[key]) errors.push(`${key}: expected ${baseline[key]}, got ${inventory[key]}`);
  }
  const files = new Map(inventory.files.map(file => [file.path, file]));
  for (const expected of baseline.representativeFiles) {
    const actual = files.get(expected.path);
    if (!actual) errors.push(`missing representative file: ${expected.path}`);
    else if (actual.sha256 !== expected.sha256) errors.push(`hash mismatch: ${expected.path}`);
  }
  if (errors.length) {
    process.stderr.write(`${errors.join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`PASS files=${inventory.fileCount} markdown=${inventory.markdownCount} aggregateSha256=${inventory.aggregateSha256}\n`);
  }
}
