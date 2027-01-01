import { useState, useRef, useEffect, useMemo } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import Sidebar from './components/Sidebar';
import { useAuth } from './context/AuthContext';
import { semanticWorkspaceSearch } from './api';
import type { SemanticEntityType, SemanticSearchResultItem } from './types';

const ENTITY_FILTER_TABS: Array<{ key: 'all' | SemanticEntityType; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'template', label: 'Templates' },
  { key: 'campaign', label: 'Campaigns' },
  { key: 'reply', label: 'Replies' },
  { key: 'contact', label: 'Contacts' },
  { key: 'draft', label: 'Drafts' },
  { key: 'sent_mail', label: 'Sent Mails' },
];

const ENTITY_TYPE_STYLE: Record<SemanticEntityType, string> = {
  template: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  campaign: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  reply: 'bg-amber-50 text-amber-800 border-amber-200',
  contact: 'bg-blue-50 text-[#0b57d0] border-blue-200',
  draft: 'bg-rose-50 text-rose-700 border-rose-200',
  sent_mail: 'bg-slate-100 text-slate-700 border-slate-200',
};

export default function App() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [globalQuery, setGlobalQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [entityTypeFilter, setEntityTypeFilter] = useState<'all' | SemanticEntityType>('all');

  const menuRef = useRef<HTMLDivElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const mobileSearchWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(globalQuery.trim());
    }, 160);
    return () => window.clearTimeout(t);
  }, [globalQuery]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
      const insideDesktop = searchWrapRef.current?.contains(e.target as Node);
      const insideMobile = mobileSearchWrapRef.current?.contains(e.target as Node);
      if (!insideDesktop && !insideMobile) {
        setSearchFocused(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        setSearchFocused(true);
      } else if (e.key === 'Escape') {
        setMobileNavOpen(false);
        setSearchFocused(false);
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Close mobile drawer on route change
  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname, location.search]);

  const trimmedQuery = globalQuery.trim();
  const effectiveSearchQuery = debouncedQuery;

  const {
    data: ragData,
    isFetching: isSearchingRag,
    refetch: refetchRagSearch,
  } = useQuery({
    queryKey: ['semantic-rag-search', effectiveSearchQuery],
    queryFn: () => semanticWorkspaceSearch({ q: effectiveSearchQuery, limit: 30 }),
    enabled: effectiveSearchQuery.length >= 2 && (searchFocused || mobileSearchOpen),
    staleTime: 8000,
  });

  const filteredResults = useMemo(() => {
    const all = ragData?.results || [];
    if (entityTypeFilter === 'all') return all;
    return all.filter((item) => item.entity_type === entityTypeFilter);
  }, [ragData?.results, entityTypeFilter]);

  const handleSelectResult = (item: SemanticSearchResultItem) => {
    setSearchFocused(false);
    setMobileSearchOpen(false);
    if (item.route && item.route.startsWith('/') && !item.route.startsWith('//')) {
      navigate(item.route);
    }
  };

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedQuery) {
      searchInputRef.current?.focus();
      return;
    }
    setDebouncedQuery(trimmedQuery);
    setSearchFocused(true);
    refetchRagSearch();
  };

  const renderRagResultsPanel = () => (
    <div className="bg-white rounded-2xl shadow-elevated border border-slate-200/95 overflow-hidden z-50 animate-scale-in">
      {/* RAG Grounded Insight Header */}
      <div className="px-3.5 py-2.5 bg-gradient-to-r from-slate-900 to-slate-800 text-white space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200">
              Semantic RAG Retrieval
            </span>
          </div>
          {isSearchingRag ? (
            <span className="text-[11px] text-blue-200">Retrieving context...</span>
          ) : (
            <span className="text-[11px] text-slate-300 tabular-nums">
              {ragData?.total_matches ?? 0} match{(ragData?.total_matches ?? 0) === 1 ? '' : 'es'}
            </span>
          )}
        </div>
        {ragData?.rag_summary && (
          <p className="text-[11px] text-slate-200 leading-relaxed">{ragData.rag_summary}</p>
        )}
        {ragData?.expanded_concepts && ragData.expanded_concepts.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
            <span className="text-[10px] text-slate-400 uppercase font-semibold">Intent:</span>
            {ragData.expanded_concepts.map((concept) => (
              <span
                key={concept}
                className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white/15 text-blue-100 border border-white/15"
              >
                {concept}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Entity Type Filter Tabs */}
      <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200/80 flex items-center gap-1 overflow-x-auto">
        {ENTITY_FILTER_TABS.map((tab) => {
          const cnt =
            tab.key === 'all'
              ? ragData?.results?.length ?? 0
              : ragData?.counts_by_type?.[tab.key] ?? 0;
          if (tab.key !== 'all' && cnt === 0) return null;
          const active = entityTypeFilter === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setEntityTypeFilter(tab.key)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer shrink-0 flex items-center gap-1 ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`text-[10px] px-1 rounded tabular-nums ${
                  active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                }`}
              >
                {cnt}
              </span>
            </button>
          );
        })}
      </div>

      {/* Ranked Semantic Results List */}
      <div className="max-h-[62dvh] sm:max-h-96 overflow-y-auto divide-y divide-slate-100">
        {isSearchingRag && !ragData ? (
          <div className="p-6 text-xs text-slate-500 text-center">
            Searching across templates, campaigns, contacts, replies, and sent mails...
          </div>
        ) : filteredResults.length === 0 ? (
          <div className="p-6 text-center space-y-1.5">
            <div className="text-xs font-semibold text-slate-700">
              No semantic matches found for &ldquo;{trimmedQuery}&rdquo;
            </div>
            <p className="text-[11px] text-slate-500">
              Try concepts like &ldquo;investor pitch&rdquo;, &ldquo;podcast&rdquo;, &ldquo;GES technology speaker&rdquo;, &ldquo;alumni&rdquo;, &ldquo;boot camp mentor&rdquo;, or a contact/company name.
            </p>
          </div>
        ) : (
          filteredResults.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectResult(item)}
              className="w-full px-3.5 py-2.5 hover:bg-blue-50/50 text-left transition-colors cursor-pointer block group"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border shrink-0 ${
                        ENTITY_TYPE_STYLE[item.entity_type] || 'bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      {item.badge}
                    </span>
                    <span className="text-xs font-semibold text-slate-900 group-hover:text-[#0b57d0] truncate">
                      {item.title}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate mt-0.5">{item.subtitle}</div>
                </div>

                <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[10px] font-bold tabular-nums shrink-0">
                  {item.match_pct}% match
                </span>
              </div>

              {item.snippet && item.snippet !== item.subtitle && (
                <p className="text-[11px] text-slate-600 mt-1 line-clamp-2 leading-relaxed bg-slate-50/80 px-2.5 py-1 rounded-lg border border-slate-100">
                  {item.snippet}
                </p>
              )}
            </button>
          ))
        )}
      </div>

      {/* Footer action to filter current mailbox view as well */}
      {trimmedQuery.length >= 2 && (
        <div className="px-3.5 py-2 bg-slate-50 border-t border-slate-200/80 flex items-center justify-between text-[11px]">
          <span className="text-slate-500">
            Click any result to open directly
          </span>
          <button
            type="button"
            onClick={() => {
              setSearchFocused(false);
              setMobileSearchOpen(false);
              navigate(`/?q=${encodeURIComponent(trimmedQuery)}`);
            }}
            className="font-semibold text-[#0b57d0] hover:underline cursor-pointer"
          >
            Filter Mail Merge list for &ldquo;{trimmedQuery}&rdquo; →
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="h-[100dvh] flex flex-col workspace-ambient overflow-hidden">
      {/* Top Header Bar */}
      <header className="relative z-30 h-14 shrink-0 bg-white/95 backdrop-blur-md px-3 sm:px-4 flex items-center justify-between gap-3 border-b border-slate-200/85 select-none shadow-2xs">
        {/* Left: Hamburger (Mobile/Tablet) + Collapse Toggle (Desktop) + Brand */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="lg:hidden p-2 -ml-1 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
            aria-label="Open navigation menu"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
            </svg>
          </button>

          <button
            type="button"
            onClick={() => setSidebarCollapsed((v) => !v)}
            className="hidden lg:inline-flex p-2 -ml-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.85}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25H12" />
            </svg>
          </button>

          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2.5 sm:gap-3 cursor-pointer hover:opacity-90 transition-opacity text-left min-w-0"
            title="Go to Home"
          >
            <img
              src="/ecell-logo-black.png"
              alt="Entrepreneurship Cell, IIT Kharagpur"
              className="h-9 sm:h-10 w-auto max-w-[190px] sm:max-w-[240px] object-contain shrink-0"
            />
            <div className="h-6 w-px bg-slate-200 hidden sm:block shrink-0" />
            <span className="text-sm sm:text-base font-bold text-slate-900 hidden sm:inline tracking-tight truncate">
              MailMerge
            </span>
          </button>
        </div>

        {/* Center: Live Semantic RAG Workspace Search (Desktop & Tablet) */}
        <div className="flex-1 max-w-2xl mx-2 hidden md:block" ref={searchWrapRef}>
          <form onSubmit={handleGlobalSearchSubmit} className="relative">
            <div className="relative flex items-center w-full bg-[#eef3fb] hover:bg-[#e7eef9] focus-within:bg-white border border-slate-200/80 focus-within:border-[#0b57d0]/60 focus-within:shadow-glow-blue rounded-full pl-3.5 pr-1.5 py-1 transition-all duration-150">
              <svg
                className="w-4 h-4 text-slate-500 mr-2 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                value={globalQuery}
                onFocus={() => setSearchFocused(true)}
                onChange={(e) => {
                  setGlobalQuery(e.target.value);
                  setEntityTypeFilter('all');
                  setSearchFocused(true);
                }}
                placeholder="Semantic search: e.g. 'shark tank investor', 'GES tech speaker', 'podcast', contacts..."
                className="w-full bg-transparent text-xs sm:text-sm text-slate-800 placeholder-slate-400 focus:outline-none py-1"
              />
              {globalQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setGlobalQuery('');
                    setDebouncedQuery('');
                    setEntityTypeFilter('all');
                    if (new URLSearchParams(location.search).has('q')) {
                      navigate(location.pathname);
                    }
                  }}
                  className="text-slate-400 hover:text-slate-700 p-1 mr-1 rounded-full cursor-pointer"
                  aria-label="Clear search"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              ) : (
                <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 mr-1.5 text-[10px] font-mono font-medium text-slate-400 bg-white/80 border border-slate-200 rounded">
                  ⌘K
                </kbd>
              )}

              <button
                type="submit"
                className="px-3 py-1 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
              >
                Search
              </button>
            </div>

            {/* Live Global Semantic RAG Results Popover */}
            {searchFocused && trimmedQuery.length >= 2 && (
              <div className="absolute left-0 right-0 mt-2 z-50">{renderRagResultsPanel()}</div>
            )}
          </form>
        </div>

        {/* Right: Mobile Search Toggle + Profile Menu */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setMobileSearchOpen((v) => !v);
              setSearchFocused(true);
            }}
            className="md:hidden p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
            aria-label="Search"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </button>

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setProfileMenuOpen((prev) => !prev)}
              className="flex items-center gap-2 pl-2.5 pr-1.5 py-1 rounded-full hover:bg-slate-100 border border-transparent hover:border-slate-200/80 transition-all cursor-pointer"
              title={user?.email || 'Account'}
              aria-expanded={profileMenuOpen}
              aria-haspopup="menu"
            >
              <span className="text-xs sm:text-sm font-semibold text-slate-800 hidden sm:inline max-w-[140px] truncate">
                {user?.name || 'Administrator'}
              </span>
              <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-slate-900 text-white font-semibold text-xs sm:text-sm flex items-center justify-center shadow-xs">
                {user?.name ? user.name[0].toUpperCase() : 'A'}
              </span>
            </button>

            {profileMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-2 w-56 bg-white rounded-xl shadow-elevated border border-slate-200/90 py-1.5 z-50 animate-scale-in"
              >
                <div className="px-4 py-2 border-b border-slate-100">
                  <div className="text-xs font-semibold text-slate-900 truncate">
                    {user?.name || 'Administrator'}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">{user?.email}</div>
                </div>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    navigate('/settings');
                  }}
                  className="w-full px-4 py-2 text-left text-xs sm:text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors cursor-pointer"
                >
                  <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                  </svg>
                  <span className="font-medium">Profile &amp; Settings</span>
                </button>

                {user?.role === 'admin' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      navigate('/admin');
                    }}
                    className="w-full px-4 py-2 text-left text-xs sm:text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors cursor-pointer"
                  >
                    <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
                    </svg>
                    <span className="font-medium">Admin Portal</span>
                  </button>
                )}

                <div className="my-1 border-t border-slate-100" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    logout();
                    navigate('/login');
                  }}
                  className="w-full px-4 py-2 text-left text-xs sm:text-sm text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 transition-colors cursor-pointer"
                >
                  <svg className="w-4 h-4 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
                  </svg>
                  <span className="font-medium">Logout</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Expandable Mobile Semantic RAG Search Strip */}
      {mobileSearchOpen && (
        <div
          ref={mobileSearchWrapRef}
          className="md:hidden bg-white border-b border-slate-200 px-3 py-2 z-30 relative animate-enter"
        >
          <form onSubmit={handleGlobalSearchSubmit} className="flex items-center gap-2">
            <input
              type="search"
              value={globalQuery}
              onChange={(e) => {
                setGlobalQuery(e.target.value);
                setEntityTypeFilter('all');
                setSearchFocused(true);
              }}
              placeholder="Semantic search templates, campaigns, contacts..."
              autoFocus
              className="flex-1 px-3.5 py-2 text-xs bg-[#eef3fb] border border-slate-200 rounded-full focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            />
            <button
              type="submit"
              className="px-3.5 py-2 rounded-full bg-slate-900 text-white text-xs font-semibold cursor-pointer"
            >
              Search
            </button>
          </form>
          {trimmedQuery.length >= 2 && (
            <div className="mt-2">{renderRagResultsPanel()}</div>
          )}
        </div>
      )}

      {/* Main Workspace Container */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Desktop Sidebar */}
        <div className="hidden lg:flex h-full">
          <Sidebar collapsed={sidebarCollapsed} />
        </div>

        {/* Mobile & Tablet Slide-over Navigation Drawer */}
        {mobileNavOpen && (
          <div className="lg:hidden fixed inset-0 z-40 flex">
            <div
              className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs"
              onClick={() => setMobileNavOpen(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 h-full flex flex-col bg-white shadow-2xl animate-drawer-in">
              <div className="h-14 px-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
                <span className="text-sm font-bold text-slate-900 tracking-tight">Navigation</span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 cursor-pointer"
                  aria-label="Close navigation menu"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">
                <Sidebar onNavigate={() => setMobileNavOpen(false)} />
              </div>
            </div>
          </div>
        )}

        {/* Active View Canvas (full-screen flex column with tight balanced bezel) */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col px-2.5 py-2 sm:px-3.5 sm:py-2.5 lg:px-4 lg:py-2.5 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
