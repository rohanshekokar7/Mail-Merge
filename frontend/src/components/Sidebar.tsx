import { useMemo, useEffect, useState } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext';
import { listCampaigns, listInboxReplies, listMailMergeDrafts } from '../api';
import {
  buildMailboxCollections,
  readStringListStorage,
  type MailboxFolderKey,
} from '../utils/mailboxes';

interface SidebarProps {
  collapsed?: boolean;
  onNavigate?: () => void;
}

interface NavItem {
  to: string;
  label: string;
  end?: boolean;
  badge?: string;
  icon: (props: { className?: string }) => JSX.Element;
}

const mailFolders: {
  folder: Exclude<MailboxFolderKey, 'all'>;
  label: string;
  icon: (props: { className?: string }) => JSX.Element;
}[] = [
  {
    folder: 'inbox',
    label: 'Inbox',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 012.012 1.244l.256.512a2.25 2.25 0 002.013 1.244h3.218a2.25 2.25 0 002.013-1.244l.256-.512a2.25 2.25 0 012.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 00-2.15-1.588H6.911a2.25 2.25 0 00-2.15 1.588L2.35 13.177a2.25 2.25 0 00-.1.661z" />
      </svg>
    ),
  },
  {
    folder: 'starred',
    label: 'Starred Mails',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z" />
      </svg>
    ),
  },
  {
    folder: 'sent',
    label: 'Sent Mails',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
      </svg>
    ),
  },
  {
    folder: 'drafts',
    label: 'Drafts',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
      </svg>
    ),
  },
  {
    folder: 'scheduled',
    label: 'Scheduled Mails',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    folder: 'spam',
    label: 'Bounces & Spam',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
      </svg>
    ),
  },
  {
    folder: 'trash',
    label: 'Trash',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
      </svg>
    ),
  },
];

const mainNav: NavItem[] = [
  {
    to: '/',
    label: 'Mail Merge',
    badge: 'Core',
    end: true,
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
      </svg>
    ),
  },
  {
    to: '/dashboard',
    label: 'Analytics',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
      </svg>
    ),
  },
  {
    to: '/campaigns',
    label: 'Campaigns',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 010 3.75H5.625a1.875 1.875 0 010-3.75z" />
      </svg>
    ),
  },
  {
    to: '/contacts',
    label: 'Contacts',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
      </svg>
    ),
  },
  {
    to: '/templates',
    label: 'Templates',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
      </svg>
    ),
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: ({ className }) => (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.24-.438.613-.431.992a6.759 6.759 0 010 .255c-.007.378.138.75.43.99l1.005.828c.424.35.534.954.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.02-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.992a6.932 6.932 0 010-.255c.007-.378-.138-.75-.43-.99l-1.004-.828a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.214-1.281z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
  },
];

export default function Sidebar({ collapsed = false, onNavigate }: SidebarProps) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const currentFolder = new URLSearchParams(location.search).get('folder');

  const { data: campaigns = [] } = useQuery({
    queryKey: ['campaigns'],
    queryFn: listCampaigns,
    staleTime: 10000,
  });

  const { data: drafts = [] } = useQuery({
    queryKey: ['mail-merge-drafts'],
    queryFn: listMailMergeDrafts,
    staleTime: 5000,
  });

  const { data: replies = [] } = useQuery({
    queryKey: ['mail-merge-inbox'],
    queryFn: listInboxReplies,
    staleTime: 15000,
  });

  const [storageVersion, setStorageVersion] = useState(0);
  useEffect(() => {
    const bump = () => setStorageVersion((v) => v + 1);
    window.addEventListener('mailmerge-storage-updated', bump);
    return () => window.removeEventListener('mailmerge-storage-updated', bump);
  }, []);

  const folderCounts = useMemo(() => {
    const starredIds = readStringListStorage('mailmerge_starred_ids');
    const trashedIds = readStringListStorage('mailmerge_trashed_ids');
    const dismissedReplies = readStringListStorage('mailmerge_dismissed_reply_ids');

    const collections = buildMailboxCollections({
      campaigns,
      drafts,
      replies,
      starredIds,
      trashedIds,
      permanentlyDismissedReplyKeys: dismissedReplies,
    });

    return {
      inbox: collections.inbox.length,
      starred: collections.starred.length,
      sent: collections.sent.length,
      drafts: collections.drafts.length,
      scheduled: collections.scheduled.length,
      spam: collections.spam.length,
      trash: collections.trash.length,
    } as Record<string, number>;
  }, [campaigns, drafts, replies, storageVersion]);

  return (
    <aside
      className={`${
        collapsed ? 'w-[72px]' : 'w-60'
      } shrink-0 h-full overflow-y-auto bg-white border-r border-slate-200/90 flex flex-col justify-between select-none transition-all duration-200`}
    >
      <div>
        {/* Primary Send Mails CTA */}
        <div className={collapsed ? 'p-2.5 pt-3.5' : 'p-3.5 pb-2 pt-3.5'}>
          <button
            type="button"
            onClick={() => {
              navigate('/');
              onNavigate?.();
              setTimeout(() => {
                window.dispatchEvent(new CustomEvent('open-mail-merge-compose'));
              }, 20);
            }}
            title="Send Mails"
            className={`w-full bg-slate-900 text-white hover:bg-slate-800 active:scale-[0.99] hover:shadow-md ${
              collapsed
                ? 'h-11 rounded-xl justify-center px-0'
                : 'py-3 px-4 rounded-xl gap-3'
            } flex items-center font-semibold text-sm shadow-sm transition-all cursor-pointer group`}
          >
            <svg
              className="w-4 h-4 text-white shrink-0 transition-transform duration-200 group-hover:translate-x-0.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2.2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5"
              />
            </svg>
            {!collapsed && <span className="text-sm tracking-tight">Send Mails</span>}
          </button>
        </div>

        {/* Navigation Sections */}
        <nav className="p-2.5 space-y-0.5">
          {!collapsed && (
            <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Workspace
            </div>
          )}
          {mainNav.map((item) => {
            const isRootWithFolder = item.to === '/' && Boolean(currentFolder);
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={onNavigate}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  `flex items-center ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-2.5 py-2'
                  } rounded-lg text-[13px] font-medium transition-all ${
                    isActive && !isRootWithFolder
                      ? 'bg-slate-100 text-slate-900 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                  }`
                }
              >
                {({ isActive }) => {
                  const active = isActive && !isRootWithFolder;
                  return (
                    <>
                      <div className="flex items-center gap-2.5 min-w-0">
                        <item.icon
                          className={`w-4 h-4 shrink-0 transition-colors ${
                            active ? 'text-[#0b57d0]' : 'text-slate-400'
                          }`}
                        />
                        {!collapsed && <span className="truncate">{item.label}</span>}
                      </div>
                      {!collapsed && item.badge && (
                        <span className="px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded bg-slate-900 text-white">
                          {item.badge}
                        </span>
                      )}
                    </>
                  );
                }}
              </NavLink>
            );
          })}

          {!collapsed ? (
            <div className="px-2.5 pt-3.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Mailboxes
            </div>
          ) : (
            <div className="my-2 border-t border-slate-100" />
          )}

          {mailFolders.map((item) => {
            const isActive =
              (location.pathname === '/' || location.pathname === '/mail-merge') &&
              currentFolder === item.folder;
            const count = folderCounts[item.folder] ?? 0;

            return (
              <button
                key={item.folder}
                type="button"
                title={collapsed ? `${item.label}${count ? ` (${count})` : ''}` : undefined}
                onClick={() => {
                  navigate(`/?folder=${item.folder}`);
                  onNavigate?.();
                }}
                className={`w-full flex items-center ${
                  collapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-2.5 py-2'
                } rounded-lg text-[13px] font-medium transition-all cursor-pointer ${
                  isActive
                    ? 'bg-blue-50/80 text-[#0b57d0] font-semibold'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <item.icon
                    className={`w-4 h-4 shrink-0 transition-colors ${
                      isActive ? 'text-[#0b57d0]' : 'text-slate-400'
                    }`}
                  />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </div>
                {!collapsed && count > 0 && (
                  <span
                    className={`text-[11px] font-semibold tabular-nums px-1.5 py-0.2 rounded-full ${
                      isActive
                        ? 'bg-[#0b57d0] text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}

          {/* Admin Portal Nav Item (Admin & Senior Managers) */}
          {(user?.role === 'admin' || user?.designation === 'senior_manager') && (
            <div className="pt-3">
              {!collapsed && (
                <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {user?.role === 'admin' ? 'Administration' : 'Portfolio Team'}
                </div>
              )}
              <NavLink
                to="/admin"
                onClick={onNavigate}
                title={collapsed ? (user?.role === 'admin' ? 'Admin Portal' : 'Portfolio Team') : undefined}
                className={({ isActive }) =>
                  `flex items-center ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-2.5 py-2'
                  } rounded-lg text-[13px] font-medium transition-all ${
                    isActive
                      ? 'bg-slate-900 text-white font-semibold shadow-sm'
                      : 'text-slate-700 hover:text-slate-900 hover:bg-slate-50 border border-slate-200/70'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <div className="flex items-center gap-2.5">
                      <svg
                        className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-500'}`}
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth="1.75"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z"
                        />
                      </svg>
                      {!collapsed && <span>{user?.role === 'admin' ? 'Admin Portal' : 'Portfolio AMs'}</span>}
                    </div>
                    {!collapsed && (
                      <span className="px-1.5 py-0.2 text-[9px] font-bold uppercase tracking-wider rounded bg-amber-100 text-amber-900 border border-amber-300">
                        {user?.role === 'admin' ? 'Admin' : 'SM'}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            </div>
          )}
        </nav>
      </div>
    </aside>
  );
}
