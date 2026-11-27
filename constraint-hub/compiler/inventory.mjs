#!/usr/bin/env node
import { resolve } from 'node:path';
import { inventoryDirectory } from './index.mjs';

function rootArgument(args) {
  const index = args.indexOf('--root');
  if (index < 0 || !args[index + 1]) throw new Error('Usage: inventory.mjs --root <directory>');
  if (args.length !== 2) throw new Error('Only --root is supported');
  return resolve(args[index + 1]);
}

try {
  const result = await inventoryDirectory(rootArgument(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
