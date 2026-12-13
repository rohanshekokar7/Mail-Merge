import type { ReactNode } from 'react';

export type StatAccent = 'slate' | 'blue' | 'emerald' | 'amber' | 'rose' | 'indigo';

interface StatCardProps {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  badge?: ReactNode;
  icon?: ReactNode;
  accent?: StatAccent;
}

const ACCENT_STYLES: Record<StatAccent, { bar: string; iconBg: string; badgeBg: string }> = {
  slate: {
    bar: 'from-slate-800 to-slate-600',
    iconBg: 'bg-slate-100 text-slate-700',
    badgeBg: 'bg-slate-100 text-slate-700',
  },
  blue: {
    bar: 'from-[#0b57d0] to-blue-500',
    iconBg: 'bg-blue-50 text-[#0b57d0]',
    badgeBg: 'bg-blue-50 text-[#0b57d0]',
  },
  emerald: {
    bar: 'from-emerald-600 to-teal-500',
    iconBg: 'bg-emerald-50 text-emerald-700',
    badgeBg: 'bg-emerald-50 text-emerald-700',
  },
  amber: {
    bar: 'from-amber-500 to-orange-500',
    iconBg: 'bg-amber-50 text-amber-700',
    badgeBg: 'bg-amber-50 text-amber-800',
  },
  rose: {
    bar: 'from-rose-600 to-pink-500',
    iconBg: 'bg-rose-50 text-rose-700',
    badgeBg: 'bg-rose-50 text-rose-700',
  },
  indigo: {
    bar: 'from-indigo-600 to-blue-600',
    iconBg: 'bg-indigo-50 text-indigo-700',
    badgeBg: 'bg-indigo-50 text-indigo-700',
  },
};

export default function StatCard({
  label,
  value,
  sub,
  badge,
  icon,
  accent = 'slate',
}: StatCardProps) {
  const theme = ACCENT_STYLES[accent] || ACCENT_STYLES.slate;

  return (
    <div className="surface-card group relative overflow-hidden rounded-xl bg-white border border-slate-200/90 p-4 sm:p-5 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:border-slate-300/90">
      {/* Subtle top lighting accent bar */}
      <div
        className={`absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r ${theme.bar} opacity-75 group-hover:opacity-100 transition-opacity`}
      />

      <div className="flex items-start justify-between gap-2">
        <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold leading-tight">
          {label}
        </div>
        {icon ? (
          <div
            className={`w-8 h-8 rounded-lg ${theme.iconBg} flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105`}
          >
            {icon}
          </div>
        ) : null}
      </div>

      <div className="mt-2 flex items-baseline gap-2 flex-wrap">
        <div className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
          {value}
        </div>
        {badge ? (
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${theme.badgeBg}`}
          >
            {badge}
          </span>
        ) : null}
      </div>

      {sub ? <div className="mt-1.5 text-xs text-slate-500 leading-snug">{sub}</div> : null}
    </div>
  );
}
