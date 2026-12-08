import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

const repositoryRoot = resolve(import.meta.dirname, '..')
const buildVersion = process.env.GITHUB_SHA?.trim() || execFileSync('git', ['-c', `safe.directory=${repositoryRoot.replaceAll('\\', '/')}`, 'rev-parse', '--short=12', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8' }).trim()
export const developmentHmrEnabled = (value = process.env.EMBEDKIT_ENABLE_DEV_HMR) => value === '1'
const enableDevelopmentHmr = developmentHmrEnabled()

export function buildVersionPlugin(): Plugin {
  return {
    name: 'embedkit-build-version',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ schemaVersion: 1, version: buildVersion }) })
    },
  }
}

export function repositoryMarkdownPlugin(): Plugin {
  const docsRoot = resolve(import.meta.dirname, '../project_files/docs')
  const publicId = 'virtual:embedkit-repository-markdown'
  const resolvedId = '\0embedkit-repository-markdown'
  const documents = {
    aiStandardsOverview: 'AI嵌入式开发规范/README.md',
    aiStartupProtocol: 'AI嵌入式开发规范/00-AI项目启动与推进协议.md',
    aiTaskRouting: 'AI嵌入式开发规范/00A-任务定级与路由.md',
    aiGateEvidence: 'AI嵌入式开发规范/00B-门禁与证据总表.md',
    aiStopAuthorization: 'AI嵌入式开发规范/00C-停止规则与授权边界.md',
    aiHandoffStatus: 'AI嵌入式开发规范/00D-交接包与状态模板.md',
    aiExecutionRules: 'AI嵌入式开发规范/01-AI执行总则.md',
    aiProjectInputs: 'AI嵌入式开发规范/02-项目输入与立项.md',
    aiRequirementsArchitecture: 'AI嵌入式开发规范/03-需求与架构.md',
    aiDetailedDesign: 'AI嵌入式开发规范/04-详细设计.md',
    aiSoftwareStandard: 'AI嵌入式开发规范/05-软件实现.md',
    aiHardwareStandard: 'AI嵌入式开发规范/06-硬件实现与制板.md',
    aiVerificationStandard: 'AI嵌入式开发规范/07-验证与交付.md',
    aiProjectVariables: 'AI嵌入式开发规范/08-项目变量模板.md',
    aiDeliverableTemplates: 'AI嵌入式开发规范/09-交付物模板库.md',
    projectDirectoryFramework: 'AI嵌入式开发规范/10-项目目录框架.md',
    generalGuide: 'AI辅助嵌入式产品开发通用指南.md',
    mcuProblemReview: 'MCU与RTOS问题解决及开发规避.md',
    linuxProblemReview: '嵌入式Linux问题解决及开发规避.md',
    knowledgeOverview: '嵌入式开发知识库/README.md',
    engineeringMethod: '嵌入式开发知识库/01-通用工程方法.md',
    mcuRtos: '嵌入式开发知识库/02-MCU与RTOS开发.md',
    embeddedLinux: '嵌入式开发知识库/03-嵌入式Linux开发.md',
    communicationStorage: '嵌入式开发知识库/04-通信存储升级与安全.md',
    testingEvidence: '嵌入式开发知识库/05-测试证据故障与发布.md',
    caseBoundaries: '嵌入式开发知识库/06-案例经验与复用边界.md',
    engineeringTemplates: '嵌入式开发知识库/07-工程模板.md',
  }
  return {
    name: 'embedkit-repository-markdown',
    enforce: 'pre',
    resolveId(source) {
      if (source === publicId) return resolvedId
    },
    load(id) {
      if (id !== resolvedId) return
      const contents = Object.fromEntries(Object.entries(documents).map(([key, path]) => [key, readFileSync(resolve(docsRoot, path), 'utf8')]))
      return `export default ${JSON.stringify(contents)}`
    },
  }
}

export default defineConfig({
  base: '/EmbedKit/',
  define: { __EMBEDKIT_BUILD_VERSION__: JSON.stringify(buildVersion) },
  plugins: [repositoryMarkdownPlugin(), buildVersionPlugin(), react(), tailwindcss()],
  server: {
    port: 3000,
    // The local product UI can host long-running AI CLI conversations. Automatic
    // HMR reloads would remount that workspace whenever project files change.
    hmr: enableDevelopmentHmr,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
})
