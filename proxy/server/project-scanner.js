import { createHash } from 'crypto';
import { readdir, realpath, stat } from 'fs/promises';
import { join, resolve } from 'path';

export const PROJECT_SCANNER_API_VERSION = 3;
export const PROJECT_SCAN_PROFILES = Object.freeze({
  standard: Object.freeze({ maxFiles: 5000, maxDepth: 12, timeoutMs: 10_000 }),
  extended: Object.freeze({ maxFiles: 50_000, maxDepth: 32, timeoutMs: 120_000 }),
});
export const PROJECT_SCAN_LIMITS = Object.freeze({ ...PROJECT_SCAN_PROFILES.extended, maxEntries: 800, maxArtifacts: 500, maxExcludedDirectories: 100 });

const ignoredDirectories = new Map([
  ['.git', '版本控制元数据'], ['.svn', '版本控制元数据'], ['.hg', '版本控制元数据'],
  ['.worktrees', 'Git 工作树容器'],
  ['node_modules', '依赖目录'], ['.pio', '工具运行目录'], ['.cache', '缓存目录'], ['__pycache__', '缓存目录'],
  ['.idea', '编辑器元数据'], ['.vscode', '编辑器元数据'], ['coverage', '测试覆盖率输出'],
  ['.ai', 'AI 生成规则目录'], ['.ai-engineering', 'AI 工程约束目录'], ['.ai-work', 'AI 工具运行目录'],
]);
const sourceExtensions = new Set(['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.s', '.asm', '.rs', '.zig']);
const configNames = new Set(['cmakelists.txt', 'makefile', 'meson.build', 'platformio.ini', 'west.yml', 'prj.conf', 'freertosconfig.h', 'rtconfig.h']);
const configExtensions = new Set(['.uvprojx', '.uvproj', '.ewp', '.eww', '.ioc', '.project', '.cproject', '.ld', '.icf', '.sct', '.dts', '.dtsi', '.yaml', '.yml']);
const artifactExtensions = new Map([['.bin', 'bin'], ['.hex', 'hex'], ['.elf', 'elf'], ['.axf', 'elf'], ['.out', 'elf'], ['.map', 'map'], ['.srec', 'srec'], ['.s19', 'srec']]);
const FILE_STAT_CONCURRENCY = 64;
const DIRECTORY_READ_CONCURRENCY = 32;

async function statFiles(files, deadline, maxSuccessful, statFile, now) {
  const results = [];
  let successful = 0;
  while (results.length < files.length && successful < maxSuccessful && now() <= deadline) {
    const batch = files.slice(results.length, results.length + FILE_STAT_CONCURRENCY);
    const batchResults = await Promise.all(batch.map(async file => {
      try { return { info: await statFile(file.path) }; }
      catch (error) { return { error }; }
    }));
    results.push(...batchResults);
    successful += batchResults.filter(result => result.info).length;
  }
  return results;
}

export function createProjectScanner(dependencies = {}) {
  const readDirectory = dependencies.readdir ?? readdir;
  const resolveRealpath = dependencies.realpath ?? realpath;
  const statFile = dependencies.stat ?? stat;
  const now = dependencies.now ?? Date.now;
  const timeoutMsByMode = dependencies.timeoutMsByMode ?? {};

  return async function scanProjectDirectoryWithDependencies(rootPath, options = {}) {
    const scanMode = options.scanMode === 'extended' ? 'extended' : 'standard', profile = PROJECT_SCAN_PROFILES[scanMode];
    const maxFiles = Math.min(profile.maxFiles, Math.max(1, Number.isSafeInteger(options.maxFiles) ? options.maxFiles : profile.maxFiles));
    const maxDepth = Math.min(profile.maxDepth, Math.max(1, Number.isSafeInteger(options.maxDepth) ? options.maxDepth : profile.maxDepth));
    const timeoutMs = Number.isSafeInteger(timeoutMsByMode[scanMode]) ? timeoutMsByMode[scanMode] : profile.timeoutMs;
    const startedAt = now(), deadline = startedAt + timeoutMs, root = await resolveRealpath(resolve(rootPath)), rootInfo = await statFile(root);
    if (!rootInfo.isDirectory()) throw new Error('Selected project path is no longer a directory');
    const inventory = { scannedAt: '', scanMode, fileCount: 0, directoryCount: 0, sourceFileCount: 0, configFileCount: 0, artifactCount: 0, maxFiles, maxDepth, truncated: false, limitReasons: [], unscannedDirectoryCount: 0, excludedDirectories: [], entries: [], warnings: [] };
    const limitReasons = new Set(), depthSamples = [];
    const artifacts = [], queue = [{ path: root, relativePath: '', depth: 0 }]; let queueIndex = 0;
    const fingerprint = createHash('sha256');
    scan: while (queueIndex < queue.length && inventory.fileCount < maxFiles) {
      if (now() > deadline) { limitReasons.add('timeout'); break; }
      const directoryBatch = queue.slice(queueIndex, queueIndex + DIRECTORY_READ_CONCURRENCY);
      const directoryResults = await Promise.all(directoryBatch.map(async current => {
        try { return { children: await readDirectory(current.path, { withFileTypes: true }) }; }
        catch (error) { return { error }; }
      }));
      for (let batchIndex = 0; batchIndex < directoryBatch.length; batchIndex += 1) {
        if (now() > deadline) { limitReasons.add('timeout'); break scan; }
        const current = directoryBatch[batchIndex], directoryResult = directoryResults[batchIndex];
        queueIndex += 1;
        if (directoryResult.error) { inventory.warnings.push(`无法读取 ${current.relativePath || '.'}：${String(directoryResult.error.message || directoryResult.error).slice(0, 160)}`); continue; }
        const children = directoryResult.children.sort((a, b) => a.name.localeCompare(b.name));
        const remainingFileCapacity = maxFiles - inventory.fileCount;
        const fileCandidates = children.filter(child => child.isFile()).map(child => ({ child, path: join(current.path, child.name) }));
        const fileStats = await statFiles(fileCandidates, deadline, remainingFileCapacity, statFile, now);
        const fileStatByName = new Map(fileCandidates.slice(0, fileStats.length).map((candidate, index) => [candidate.child.name, fileStats[index]]));
        for (const child of children) {
          if (inventory.fileCount >= maxFiles) { limitReasons.add('file-count'); break; }
          const childRelative = current.relativePath ? `${current.relativePath}/${child.name}` : child.name, childPath = join(current.path, child.name);
          if (child.isSymbolicLink()) { inventory.warnings.push(`已跳过符号链接：${childRelative}`); continue; }
          if (child.isDirectory()) {
            const ignoredReason = ignoredDirectories.get(child.name.toLowerCase()) || (/^(?:build|dist|out|target|debug|release)$/i.test(child.name) ? '生成输出目录' : '');
            if (ignoredReason) { inventory.excludedDirectoryCount = (inventory.excludedDirectoryCount || 0) + 1; if (inventory.excludedDirectories.length < PROJECT_SCAN_LIMITS.maxExcludedDirectories) inventory.excludedDirectories.push({ path: childRelative, reason: ignoredReason }); continue; }
            inventory.directoryCount += 1;
            if (inventory.entries.length < PROJECT_SCAN_LIMITS.maxEntries) inventory.entries.push({ path: childRelative, kind: 'directory' });
            if (current.depth < maxDepth) queue.push({ path: childPath, relativePath: childRelative, depth: current.depth + 1 });
            else { limitReasons.add('depth'); inventory.unscannedDirectoryCount += 1; if (depthSamples.length < 5) depthSamples.push(childRelative); }
            continue;
          }
          if (!child.isFile()) continue;
          const fileResult = fileStatByName.get(child.name);
          if (!fileResult) { limitReasons.add('timeout'); break; }
          if (fileResult.error) { inventory.warnings.push(`文件在扫描期间发生变化：${childRelative}`); continue; }
          const info = fileResult.info;
          inventory.fileCount += 1;
          fingerprint.update(`${childRelative}\0${info.size}\0${Math.trunc(info.mtimeMs)}\n`);
          const lower = child.name.toLowerCase(), extension = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : '';
          const category = artifactExtensions.has(extension) ? 'artifact' : configNames.has(lower) || configExtensions.has(extension) || lower.endsWith('.mk') ? 'config' : sourceExtensions.has(extension) ? 'source' : 'other';
          if (category === 'source') inventory.sourceFileCount += 1;
          if (category === 'config') inventory.configFileCount += 1;
          if (category === 'artifact') { inventory.artifactCount += 1; artifacts.push({ path: childRelative, kind: artifactExtensions.get(extension), byteLength: info.size, modifiedAt: info.mtime.toISOString() }); }
          if (inventory.entries.length < PROJECT_SCAN_LIMITS.maxEntries) inventory.entries.push({ path: childRelative, kind: 'file', category, byteLength: info.size });
        }
      }
    }
    const pendingDirectoryCount = queue.length - queueIndex;
    if (pendingDirectoryCount) { if (inventory.fileCount >= maxFiles) limitReasons.add('file-count'); inventory.unscannedDirectoryCount += pendingDirectoryCount; }
    inventory.limitReasons = [...limitReasons]; inventory.truncated = inventory.limitReasons.length > 0;
    if (limitReasons.has('file-count')) inventory.warnings.push(`已达到文件数量上限 ${maxFiles}，仍有目录未完成扫描`);
    if (limitReasons.has('depth')) inventory.warnings.push(`已达到目录深度上限 ${maxDepth}；示例：${depthSamples.join('、')}`);
    if (limitReasons.has('timeout')) inventory.warnings.push(`扫描超过 ${timeoutMs} ms，已停止并保留当前结果`);
    inventory.scannedAt = new Date().toISOString();
    return { schemaVersion: PROJECT_SCANNER_API_VERSION, scanPurpose: 'project-access-inventory', sourceFingerprint: fingerprint.digest('hex'), fingerprintBasis: 'relative-path-size-mtime', rootName: root.split(/[\\/]/).filter(Boolean).pop() || root, durationMs: now() - startedAt, inventory, artifacts: artifacts.slice(0, PROJECT_SCAN_LIMITS.maxArtifacts) };
  };
}

export const scanProjectDirectory = createProjectScanner();
