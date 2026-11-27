#!/usr/bin/env node
import { resolve } from 'node:path';
import { compileKnowledgePackage, ConstraintCompileError } from './index.mjs';

function parseArgs(args) {
  const result = { check: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--check') result.check = true;
    else if (['--source', '--manifest', '--output'].includes(arg)) result[arg.slice(2)] = args[++index];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!result.source || !result.manifest) throw new Error('Usage: compile.mjs --source <dir> --manifest <file> [--check | --output <empty-dir>]');
  if (!result.check && !result.output) throw new Error('Choose --check or provide --output');
  return result;
}

try {
  const options = parseArgs(process.argv.slice(2));
  const result = await compileKnowledgePackage({
    sourceDir: resolve(options.source),
    manifestPath: resolve(options.manifest),
    outputDir: options.check ? null : resolve(options.output),
  });
  process.stdout.write(`${JSON.stringify(result.report, null, 2)}\n`);
} catch (error) {
  const details = error instanceof ConstraintCompileError ? error.details : [];
  process.stderr.write(`${error.message}\n${details.map(item => `- ${item}`).join('\n')}${details.length ? '\n' : ''}`);
  process.exitCode = 1;
}
