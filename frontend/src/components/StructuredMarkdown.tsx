import { Fragment, useMemo, type ReactNode } from 'react';
import { parseMarkdownBlocks, type MarkdownBlock } from '../features/resources/markdownDocument';

const conclusionHeading = /(结论|总结|最终结果|关键发现|建议|风险|验证结果)/;

function decorateBlocks(blocks: Array<MarkdownBlock>) {
  let highlightedLevel = 0;
  return blocks.map(block => {
    if (block.type === 'heading') {
      if (highlightedLevel && block.level <= highlightedLevel) highlightedLevel = 0;
      const conclusion = conclusionHeading.test(block.text);
      if (conclusion) highlightedLevel = block.level;
      return { block, conclusion, highlighted: conclusion };
    }
    return { block, conclusion: false, highlighted: highlightedLevel > 0 };
  });
}

function inlineContent(text: string): ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g).filter(Boolean).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index} className="rounded bg-black/30 px-1 py-0.5 text-[0.92em] text-cyan-300">{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index} className="font-semibold text-gray-100">{part.slice(2, -2)}</strong>;
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link && /^https:\/\//i.test(link[2])) return <a key={index} href={link[2]} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline decoration-blue-500/40 underline-offset-2">{link[1]}</a>;
    if (link) return <span key={index}>{link[1]}</span>;
    return <Fragment key={index}>{part}</Fragment>;
  });
}

export default function StructuredMarkdown({ content, live = false }: { content: string; live?: boolean }) {
  const decorated = useMemo(() => decorateBlocks(parseMarkdownBlocks(content)), [content]);
  return <div className={`space-y-2 break-words text-xs leading-5 ${live ? 'ai-live-output text-black' : 'text-gray-300'}`}>
    {decorated.map(({ block, conclusion, highlighted }, index) => {
      if (block.type === 'heading') {
        return <h4 key={index} className={conclusion ? 'rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 font-semibold text-amber-200' : 'pt-1 font-semibold text-gray-100'}>{conclusion && <span className="mr-2 rounded bg-amber-300/15 px-1.5 py-0.5 text-[9px] uppercase tracking-wide">结论</span>}{inlineContent(block.text)}</h4>;
      }
      const sectionClass = highlighted ? 'border-l-2 border-amber-400/40 bg-amber-400/[0.04] px-3 py-1' : '';
      if (block.type === 'paragraph') return <p key={index} className={sectionClass}>{inlineContent(block.text)}</p>;
      if (block.type === 'quote') return <blockquote key={index} className="border-l-2 border-blue-400/50 bg-blue-500/5 px-3 py-2 text-gray-400">{inlineContent(block.text)}</blockquote>;
      if (block.type === 'rule') return <hr key={index} className="border-[#30363d]" />;
      if (block.type === 'code') return <div key={index} className="overflow-hidden rounded-md border border-[#30363d] bg-black/20"><div className="border-b border-[#30363d] px-3 py-1 text-[9px] uppercase text-gray-600">{block.language || 'text'}</div><pre className="overflow-x-auto p-3 text-[11px] leading-5 text-gray-300"><code>{block.text}</code></pre></div>;
      if (block.type === 'list') {
        const Tag = block.ordered ? 'ol' : 'ul';
        return <Tag key={index} className={`${sectionClass} space-y-1 pl-6 ${block.ordered ? 'list-decimal' : 'list-disc'}`}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{inlineContent(item)}</li>)}</Tag>;
      }
      return <div key={index} aria-label="AI 对比表格" className="overflow-x-auto rounded-md border border-blue-400/25"><table className="min-w-full border-collapse text-left text-[11px]"><thead className="bg-blue-500/10 text-blue-100"><tr>{block.headers.map((cell, cellIndex) => <th key={cellIndex} className="border-b border-r border-[#30363d] px-3 py-2 font-semibold last:border-r-0">{inlineContent(cell)}</th>)}</tr></thead><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex} className="border-b border-[#30363d] last:border-0 odd:bg-white/[0.015]">{block.headers.map((_, cellIndex) => <td key={cellIndex} className="border-r border-[#30363d] px-3 py-2 align-top last:border-r-0">{inlineContent(row[cellIndex] ?? '')}</td>)}</tr>)}</tbody></table></div>;
    })}
    {live && <span className="inline-block h-3 w-1 animate-pulse bg-purple-300" aria-hidden="true" />}
  </div>;
}
