import { useState } from 'react';
import { ChevronDown, ChevronRight, CircleDot } from 'lucide-react';
import type { MindMapNode } from '../types';

interface MindMapProps {
  root: MindMapNode;
}

/** 可折叠的思维导图：中心主题 -> 分支 -> 叶子节点 */
function Branch({ node, depth }: { node: MindMapNode; depth: number }) {
  const [open, setOpen] = useState(true);
  const hasChildren = node.children.length > 0;

  if (depth === 0) {
    return (
      <div className="flex flex-col items-center">
        <div className="inline-flex max-w-full items-center gap-2 rounded-2xl bg-gradient-to-br from-brand-500 to-indigo-600 px-5 py-3 text-center text-sm font-semibold text-white shadow-lg shadow-brand-500/25">
          <CircleDot size={16} /> {node.label}
        </div>
        {hasChildren && (
          <>
            <div className="h-6 w-px bg-slate-200 dark:bg-slate-700" />
            <div className="flex flex-wrap justify-center gap-4">
              {node.children.map((child) => (
                <Branch key={child.id} node={child} depth={1} />
              ))}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="min-w-[190px] max-w-[280px] flex-1 rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:min-w-[220px]">
      <button
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 text-left text-sm font-semibold text-slate-800 dark:text-slate-100"
      >
        {hasChildren ? (
          open ? <ChevronDown size={15} className="text-brand-500" /> : <ChevronRight size={15} className="text-slate-400" />
        ) : (
          <span className="h-1.5 w-1.5 rounded-full bg-brand-400" />
        )}
        <span className="truncate">{node.label}</span>
      </button>
      {hasChildren && open && (
        <ul className="mt-2 space-y-1.5 border-l-2 border-brand-100 pl-3 dark:border-brand-900">
          {node.children.map((leaf) => (
            <li key={leaf.id} className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              {leaf.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function MindMap({ root }: MindMapProps) {
  return (
    <div className="overflow-x-auto rounded-2xl bg-slate-50 p-6 dark:bg-slate-950/60">
      <div className="min-w-[640px]">
        <Branch node={root} depth={0} />
      </div>
    </div>
  );
}
