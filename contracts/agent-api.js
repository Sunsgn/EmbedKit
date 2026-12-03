export const AGENT_PROTOCOL_VERSION = 1;

export const AGENT_CAPABILITIES = Object.freeze({
  SERIAL: 'serial',
  SERIAL_DRIVER_DIAGNOSTICS: 'serial-driver-diagnostics',
  SERIAL_DRIVER_INSTALLATION: 'serial-driver-installation',
  TCP_CLIENT: 'tcp-client',
  TCP_SERVER: 'tcp-server',
  UDP_CLIENT: 'udp-client',
  UDP_SERVER: 'udp-server',
  NETWORK_FRAMING: 'network-framing',
  SESSION_RESTORE: 'session-restore',
  NETWORK_SESSION_RESTORE: 'network-session-restore',
  STRUCTURED_ERRORS: 'structured-errors',
  PROJECT_BUILD: 'project-build',
  PROJECT_SCAN: 'project-scan',
  PROJECT_CREATE: 'project-create',
  PROJECT_CONSTRAINT_INSTALL: 'project-constraint-install',
  LOCAL_PICKER: 'local-picker',
  LOCAL_DIRECTORY_BROWSER: 'local-directory-browser',
  LOCAL_FILE_READ: 'local-file-read',
  ELF_ANALYSIS: 'elf-analysis',
  SOFTWARE_ENVIRONMENT: 'software-environment',
  SOFTWARE_INSTALLATION: 'software-installation',
  PART_SOURCE_STATUS: 'part-source-status',
  PART_DETAILS_ONLINE: 'part-details-online',
  PART_DOCUMENT_DISCOVERY: 'part-document-discovery',
  PART_DOCUMENT_READ: 'part-document-read',
  CONSTRAINT_HUB_READONLY_DIAGNOSTICS: 'constraint-hub-readonly-diagnostics',
  CONSTRAINT_HUB_PACKAGE_IMPORT: 'constraint-hub-package-import',
});

const route = (id, method, path, capability, options = {}) => Object.freeze({
  id,
  method,
  path,
  capability,
  timeoutMs: options.timeoutMs ?? 5_000,
  binary: options.binary === true,
});

export const AGENT_ROUTES = Object.freeze({
  status: route('agent.status', 'GET', '/api/agent/status', null, { timeoutMs: 2_000 }),
  constraintHubStatus: route('constraints.status', 'GET', '/api/constraints/status', AGENT_CAPABILITIES.CONSTRAINT_HUB_READONLY_DIAGNOSTICS, { timeoutMs: 2_000 }),
  constraintHubSelfTest: route('constraints.self-test', 'POST', '/api/constraints/self-test', AGENT_CAPABILITIES.CONSTRAINT_HUB_READONLY_DIAGNOSTICS, { timeoutMs: 30_000 }),
  constraintHubImportRelease: route('constraints.import-release', 'POST', '/api/constraints/releases/import', AGENT_CAPABILITIES.CONSTRAINT_HUB_PACKAGE_IMPORT, { timeoutMs: 120_000 }),
  environmentInstallations: route('environment.installations', 'GET', '/api/environment/installations', AGENT_CAPABILITIES.SOFTWARE_ENVIRONMENT, { timeoutMs: 20_000 }),
  environmentInstallManifests: route('environment.install-manifests', 'GET', '/api/environment/install-manifests', AGENT_CAPABILITIES.SOFTWARE_INSTALLATION),
  environmentInstallJobs: route('environment.install-jobs', 'POST', '/api/environment/install-jobs', AGENT_CAPABILITIES.SOFTWARE_INSTALLATION, { timeoutMs: 20_000 }),
  environmentInstallJob: route('environment.install-job', 'GET', '/api/environment/install-jobs/:jobId', AGENT_CAPABILITIES.SOFTWARE_INSTALLATION),
  environmentInstallJobCancel: route('environment.install-job-cancel', 'DELETE', '/api/environment/install-jobs/:jobId', AGENT_CAPABILITIES.SOFTWARE_INSTALLATION),
  environmentInstallJobUnsupported: route('environment.install-job-unsupported', 'POST', '/api/environment/install-jobs/:jobId', AGENT_CAPABILITIES.SOFTWARE_INSTALLATION),
  fileSelect: route('files.select', 'POST', '/api/files/select', AGENT_CAPABILITIES.LOCAL_PICKER, { timeoutMs: 300_000 }),
  directoryBrowserStart: route('files.directory-browser-start', 'POST', '/api/files/directory-browser/sessions', AGENT_CAPABILITIES.LOCAL_DIRECTORY_BROWSER),
  directoryBrowserNode: route('files.directory-browser-node', 'GET', '/api/files/directory-browser/nodes/:nodeId', AGENT_CAPABILITIES.LOCAL_DIRECTORY_BROWSER, { timeoutMs: 20_000 }),
  directoryBrowserCreate: route('files.directory-browser-create', 'POST', '/api/files/directory-browser/nodes/:nodeId/directories', AGENT_CAPABILITIES.LOCAL_DIRECTORY_BROWSER, { timeoutMs: 20_000 }),
  directoryBrowserSelect: route('files.directory-browser-select', 'POST', '/api/files/directory-browser/nodes/:nodeId/select', AGENT_CAPABILITIES.LOCAL_DIRECTORY_BROWSER),
  directoryBrowserClose: route('files.directory-browser-close', 'DELETE', '/api/files/directory-browser/sessions/:sessionId', AGENT_CAPABILITIES.LOCAL_DIRECTORY_BROWSER),
  fileSelection: route('files.selection', 'GET', '/api/files/selections/:selectionId', AGENT_CAPABILITIES.LOCAL_FILE_READ),
  fileRevoke: route('files.revoke', 'DELETE', '/api/files/selections/:selectionId', AGENT_CAPABILITIES.LOCAL_FILE_READ),
  fileChunk: route('files.chunk', 'GET', '/api/files/selections/:selectionId/chunk', AGENT_CAPABILITIES.LOCAL_FILE_READ),
  projectScan: route('projects.scan', 'POST', '/api/projects/scan', AGENT_CAPABILITIES.PROJECT_SCAN, { timeoutMs: 20_000 }),
  projectDirectoryCreate: route('projects.directory-create', 'POST', '/api/projects/directories', AGENT_CAPABILITIES.PROJECT_CREATE, { timeoutMs: 20_000 }),
  projectDirectoryRollback: route('projects.directory-rollback', 'DELETE', '/api/projects/directories/:operationId', AGENT_CAPABILITIES.PROJECT_CREATE),
  projectConstraintInstall: route('projects.constraint-install', 'POST', '/api/projects/constraints/install', AGENT_CAPABILITIES.PROJECT_CONSTRAINT_INSTALL, { timeoutMs: 30_000 }),
  projectConstraintRollback: route('projects.constraint-rollback', 'DELETE', '/api/projects/constraints/installations/:operationId', AGENT_CAPABILITIES.PROJECT_CONSTRAINT_INSTALL, { timeoutMs: 20_000 }),
  elfAnalyze: route('elf.analyze', 'GET', '/api/elf/analyze/:selectionId', AGENT_CAPABILITIES.ELF_ANALYSIS, { timeoutMs: 30_000 }),
  elfLookup: route('elf.lookup', 'GET', '/api/elf/analyses/:analysisId/lookup', AGENT_CAPABILITIES.ELF_ANALYSIS),
  elfDisassemble: route('elf.disassemble', 'GET', '/api/elf/analyses/:analysisId/disassemble', AGENT_CAPABILITIES.ELF_ANALYSIS, { timeoutMs: 10_000 }),
  buildDetect: route('build.detect', 'POST', '/api/build/detect', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildJobs: route('build.jobs', 'POST', '/api/build/jobs', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildJobsList: route('build.jobs-list', 'GET', '/api/build/jobs', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildJob: route('build.job', 'GET', '/api/build/jobs/:jobId', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildJobCancel: route('build.job-cancel', 'DELETE', '/api/build/jobs/:jobId', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildJobUnsupported: route('build.job-unsupported', 'POST', '/api/build/jobs/:jobId', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildArtifactSelect: route('build.artifact-select', 'POST', '/api/build/jobs/:jobId/artifacts/:artifactIndex/select', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildArtifactSelectReadUnsupported: route('build.artifact-select-read-unsupported', 'GET', '/api/build/jobs/:jobId/artifacts/:artifactIndex/select', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildArtifactSelectDeleteUnsupported: route('build.artifact-select-delete-unsupported', 'DELETE', '/api/build/jobs/:jobId/artifacts/:artifactIndex/select', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildArtifactHash: route('build.artifact-hash', 'POST', '/api/build/jobs/:jobId/artifacts/:artifactIndex/hash', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildArtifactHashReadUnsupported: route('build.artifact-hash-read-unsupported', 'GET', '/api/build/jobs/:jobId/artifacts/:artifactIndex/hash', AGENT_CAPABILITIES.PROJECT_BUILD),
  buildArtifactHashDeleteUnsupported: route('build.artifact-hash-delete-unsupported', 'DELETE', '/api/build/jobs/:jobId/artifacts/:artifactIndex/hash', AGENT_CAPABILITIES.PROJECT_BUILD),
  serialStatus: route('serial.status', 'GET', '/api/serial/status', AGENT_CAPABILITIES.SERIAL),
  serialPorts: route('serial.ports', 'GET', '/api/serial/ports', AGENT_CAPABILITIES.SERIAL),
  serialSessions: route('serial.sessions', 'POST', '/api/serial/sessions', AGENT_CAPABILITIES.SERIAL),
  serialSessionsList: route('serial.sessions-list', 'GET', '/api/serial/sessions', AGENT_CAPABILITIES.SERIAL),
  serialSession: route('serial.session', 'GET', '/api/serial/sessions/:sessionId', AGENT_CAPABILITIES.SERIAL),
  serialSessionClose: route('serial.session-close', 'DELETE', '/api/serial/sessions/:sessionId', AGENT_CAPABILITIES.SERIAL),
  serialSend: route('serial.send', 'POST', '/api/serial/sessions/:sessionId/send', AGENT_CAPABILITIES.SERIAL),
  serialSignals: route('serial.signals', 'POST', '/api/serial/sessions/:sessionId/signals', AGENT_CAPABILITIES.SERIAL),
  serialConfig: route('serial.config', 'POST', '/api/serial/sessions/:sessionId/config', AGENT_CAPABILITIES.SERIAL),
  serialSessionUnsupportedGet: route('serial.session-unsupported-get', 'GET', '/api/serial/sessions/:sessionId/:operation', AGENT_CAPABILITIES.SERIAL),
  serialSessionUnsupportedPost: route('serial.session-unsupported-post', 'POST', '/api/serial/sessions/:sessionId/:operation', AGENT_CAPABILITIES.SERIAL),
  serialSessionUnsupportedDelete: route('serial.session-unsupported-delete', 'DELETE', '/api/serial/sessions/:sessionId/:operation', AGENT_CAPABILITIES.SERIAL),
  serialDrivers: route('serial.drivers', 'GET', '/api/serial/drivers', AGENT_CAPABILITIES.SERIAL_DRIVER_DIAGNOSTICS, { timeoutMs: 20_000 }),
  serialDriverInstall: route('serial.driver-install', 'POST', '/api/serial/drivers/install', AGENT_CAPABILITIES.SERIAL_DRIVER_INSTALLATION, { timeoutMs: 150_000 }),
  networkStatus: route('network.status', 'GET', '/api/network/status', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSessions: route('network.sessions', 'POST', '/api/network/sessions', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSessionsList: route('network.sessions-list', 'GET', '/api/network/sessions', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSession: route('network.session', 'GET', '/api/network/sessions/:sessionId', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSessionClose: route('network.session-close', 'DELETE', '/api/network/sessions/:sessionId', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSend: route('network.send', 'POST', '/api/network/sessions/:sessionId/send', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSessionUnsupportedGet: route('network.session-unsupported-get', 'GET', '/api/network/sessions/:sessionId/:operation', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSessionUnsupportedPost: route('network.session-unsupported-post', 'POST', '/api/network/sessions/:sessionId/:operation', AGENT_CAPABILITIES.TCP_CLIENT),
  networkSessionUnsupportedDelete: route('network.session-unsupported-delete', 'DELETE', '/api/network/sessions/:sessionId/:operation', AGENT_CAPABILITIES.TCP_CLIENT),
  aiServers: route('ai.servers', 'GET', '/api/servers'),
  aiServersPostCompatibility: route('ai.servers-post-compatibility', 'POST', '/api/servers'),
  aiServersDeleteCompatibility: route('ai.servers-delete-compatibility', 'DELETE', '/api/servers'),
  aiModels: route('ai.models', 'GET', '/api/models'),
  aiModelsPostCompatibility: route('ai.models-post-compatibility', 'POST', '/api/models'),
  aiModelsDeleteCompatibility: route('ai.models-delete-compatibility', 'DELETE', '/api/models'),
  aiProxyGet: route('ai.proxy-get', 'GET', '/proxy/:target'),
  aiProxyPost: route('ai.proxy-post', 'POST', '/proxy/:target'),
  aiProxyDelete: route('ai.proxy-delete', 'DELETE', '/proxy/:target'),
  partSources: route('parts.sources', 'GET', '/api/parts/sources', AGENT_CAPABILITIES.PART_SOURCE_STATUS, { timeoutMs: 3_000 }),
  partDetails: route('parts.details', 'GET', '/api/component-details', AGENT_CAPABILITIES.PART_DETAILS_ONLINE, { timeoutMs: 12_000 }),
  partDetailsLegacy: route('parts.details-legacy', 'GET', '/api/chip-details', AGENT_CAPABILITIES.PART_DETAILS_ONLINE, { timeoutMs: 12_000 }),
  partDetailsLegacyPostCompatibility: route('parts.details-legacy-post-compatibility', 'POST', '/api/chip-details', AGENT_CAPABILITIES.PART_DETAILS_ONLINE, { timeoutMs: 12_000 }),
  partDetailsLegacyDeleteCompatibility: route('parts.details-legacy-delete-compatibility', 'DELETE', '/api/chip-details', AGENT_CAPABILITIES.PART_DETAILS_ONLINE, { timeoutMs: 12_000 }),
  partDocuments: route('parts.documents', 'GET', '/api/parts/documents', AGENT_CAPABILITIES.PART_DOCUMENT_DISCOVERY, { timeoutMs: 30_000 }),
  partDocumentContent: route('parts.document-content', 'GET', '/api/parts/document-content', AGENT_CAPABILITIES.PART_DOCUMENT_READ, { timeoutMs: 45_000, binary: true }),
});

export function listAgentCapabilities(platform = '') {
  const capabilities = Object.values(AGENT_CAPABILITIES).filter(value => ![AGENT_CAPABILITIES.SERIAL_DRIVER_INSTALLATION, AGENT_CAPABILITIES.CONSTRAINT_HUB_PACKAGE_IMPORT].includes(value));
  if (platform === 'win32') capabilities.push(AGENT_CAPABILITIES.SERIAL_DRIVER_INSTALLATION);
  return capabilities;
}

export function validateAgentContract() {
  const routeIds = new Set();
  for (const definition of Object.values(AGENT_ROUTES)) {
    if (routeIds.has(definition.id)) throw new Error(`Duplicate Agent route id: ${definition.id}`);
    if (!definition.path.startsWith('/api/') && !definition.path.startsWith('/proxy/')) throw new Error(`Agent route must start with /api/ or /proxy/: ${definition.id}`);
    if (definition.capability && !Object.values(AGENT_CAPABILITIES).includes(definition.capability)) throw new Error(`Unknown Agent capability: ${definition.capability}`);
    routeIds.add(definition.id);
  }
  return { protocolVersion: AGENT_PROTOCOL_VERSION, routes: routeIds.size, capabilities: Object.keys(AGENT_CAPABILITIES).length };
}
