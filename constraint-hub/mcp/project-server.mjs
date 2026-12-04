#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runConstraintStdioServer } from './stdio-server.mjs';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const authorityRoot = resolve(moduleDirectory, '../../project_files/docs/嵌入式开发/V6.0_本地启动包/out/最终版/AI嵌入式全栈开发约束');

runConstraintStdioServer({ args: ['--full-candidate-root', authorityRoot] }).catch(error => {
  process.stderr.write(`[constraint-hub] startup failed: ${error.message}\n`);
  process.exitCode = 1;
});
