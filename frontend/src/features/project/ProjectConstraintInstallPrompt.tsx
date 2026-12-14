import { FileCheck2, ShieldCheck } from 'lucide-react';
import type { ConstraintInstallMode } from '../../services/projectConstraints';

interface Props {
  action: 'create' | 'import';
  onContinue: (installConstraints: ConstraintInstallMode | 'none') => void;
  onCancel: () => void;
}

export default function ProjectConstraintInstallPrompt({ action, onContinue, onCancel }: Props) {
  const actionLabel = action === 'create' ? '新建本地工程' : '导入已有工程';

  return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="constraint-install-prompt-title" className="w-full max-w-lg rounded-2xl border border-blue-500/30 bg-[#161b22] p-6 shadow-2xl">
      <div className="flex items-start gap-3">
        <span className="rounded-xl bg-blue-500/10 p-2.5 text-blue-300"><ShieldCheck size={20} /></span>
        <div className="min-w-0 flex-1">
          <h2 id="constraint-install-prompt-title" className="text-base font-semibold">选择工程约束</h2>
          <p className="mt-2 text-xs leading-6 text-gray-400">{actionLabel}时选择约束范围。通用约束只生成根目录 <code className="text-blue-300">AGENTS.md</code> 和通用约束文档；嵌入式专用约束会额外安装嵌入式专业规则。</p>
        </div>
      </div>
      <div className="mt-4 rounded-lg border border-yellow-500/20 bg-yellow-500/5 p-3 text-[11px] leading-5 text-yellow-300">
        <FileCheck2 size={13} className="mr-1.5 inline" />已有项目规则不会被覆盖；通用安装不会生成 CLAUDE.md、GEMINI.md 或 AI-INSTRUCTIONS.md。选择不安装则不新增任何约束文档。
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-lg border border-[#30363d] px-4 py-2.5 text-xs text-gray-400">取消</button>
        <button type="button" onClick={() => onContinue('none')} className="rounded-lg border border-[#30363d] px-4 py-2.5 text-xs text-gray-200">不安装并继续</button>
        <button type="button" onClick={() => onContinue('general')} className="rounded-lg border border-cyan-500/40 px-4 py-2.5 text-xs text-cyan-200">安装通用约束并继续</button>
        <button type="button" onClick={() => onContinue('embedded')} className="rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white">安装嵌入式约束并继续</button>
      </div>
    </section>
  </div>;
}
