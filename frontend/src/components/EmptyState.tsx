import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  fullHeight?: boolean;
}

export default function EmptyState({
  title,
  description,
  action,
  icon,
  fullHeight = true,
}: EmptyStateProps) {
  return (
    <div
      className={`surface-card bg-white rounded-xl border border-slate-200/90 p-8 sm:p-10 text-center animate-enter ${
        fullHeight ? 'flex-1 min-h-[300px] flex flex-col items-center justify-center' : ''
      }`}
    >
      <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 mx-auto mb-3 flex items-center justify-center">
        {icon || (
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
          </svg>
        )}
      </div>
      <div className="text-sm font-semibold text-slate-900">{title}</div>
      {description ? (
        <div className="mt-1 text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
          {description}
        </div>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
