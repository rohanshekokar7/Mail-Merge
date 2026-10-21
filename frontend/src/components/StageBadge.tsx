import type { Stage } from '../types';

interface StageConfig {
  bg: string;
  text: string;
  border: string;
  dot: string;
}

const STAGE_CONFIG: Record<Stage, StageConfig> = {
  new: {
    bg: 'bg-slate-50',
    text: 'text-slate-700',
    border: 'border-slate-200',
    dot: 'bg-slate-400',
  },
  contacted: {
    bg: 'bg-blue-50/80',
    text: 'text-blue-700',
    border: 'border-blue-200/80',
    dot: 'bg-blue-500',
  },
  opened: {
    bg: 'bg-sky-50/80',
    text: 'text-sky-700',
    border: 'border-sky-200/80',
    dot: 'bg-sky-500',
  },
  replied: {
    bg: 'bg-indigo-50/80',
    text: 'text-indigo-700',
    border: 'border-indigo-200/80',
    dot: 'bg-indigo-500',
  },
  interested: {
    bg: 'bg-amber-50/80',
    text: 'text-amber-800',
    border: 'border-amber-200/80',
    dot: 'bg-amber-500',
  },
  registered: {
    bg: 'bg-emerald-50/80',
    text: 'text-emerald-800',
    border: 'border-emerald-200/80',
    dot: 'bg-emerald-500',
  },
  lost: {
    bg: 'bg-rose-50/80',
    text: 'text-rose-700',
    border: 'border-rose-200/80',
    dot: 'bg-rose-500',
  },
};

export default function StageBadge({ stage }: { stage: Stage }) {
  const conf = STAGE_CONFIG[stage] || STAGE_CONFIG.new;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border ${conf.bg} ${conf.text} ${conf.border}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${conf.dot}`} />
      <span className="capitalize">{stage}</span>
    </span>
  );
}
