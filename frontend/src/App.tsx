import { useState, useRef, useEffect, useMemo } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import Sidebar from './components/Sidebar';
import { useAuth } from './context/AuthContext';
import { listCampaigns, listContacts } from './api';

export default function App() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [globalQuery, setGlobalQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);

  const menuRef = useRef<HTMLDivElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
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

  const { data: campaigns } = useQuery({
    queryKey: ['campaigns'],
    queryFn: listCampaigns,
    staleTime: 15000,
  });

  const { data: matchedContactsData } = useQuery({
    queryKey: ['global-search-contacts', trimmedQuery],
    queryFn: () => listContacts({ search: trimmedQuery, limit: 5 }),
    enabled: trimmedQuery.length >= 2 && searchFocused,
    staleTime: 10000,
  });

  const matchedCampaigns = useMemo(() => {
    if (!trimmedQuery || !campaigns) return [];
    const low = trimmedQuery.toLowerCase();
    return campaigns.filter((c) => c.name.toLowerCase().includes(low)).slice(0, 5);
  }, [campaigns, trimmedQuery]);

  const matchedContacts = matchedContactsData?.items || [];

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedQuery) return;
    setSearchFocused(false);
    setMobileSearchOpen(false);
    navigate(`/?q=${encodeURIComponent(trimmedQuery)}`);
  };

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

        {/* Center: Live Global Workspace Search (Desktop & Tablet) */}
        <div className="flex-1 max-w-xl mx-2 hidden md:block" ref={searchWrapRef}>
          <form onSubmit={handleGlobalSearchSubmit} className="relative">
            <div className="relative flex items-center w-full bg-[#eef3fb] hover:bg-[#e7eef9] focus-within:bg-white border border-slate-200/80 focus-within:border-[#0b57d0]/60 focus-within:shadow-glow-blue rounded-full px-4 py-2 transition-all duration-150">
              <svg
                className="w-4 h-4 text-slate-500 mr-2.5 shrink-0"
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
                  setSearchFocused(true);
                }}
                placeholder="Search mail merges, campaigns, or contacts..."
                className="w-full bg-transparent text-sm text-slate-800 placeholder-slate-400 focus:outline-none"
              />
              {globalQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setGlobalQuery('');
                    if (new URLSearchParams(location.search).has('q')) {
                      navigate(location.pathname);
                    }
                  }}
                  className="text-slate-400 hover:text-slate-700 p-0.5 rounded-full cursor-pointer"
                  aria-label="Clear search"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              ) : (
                <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-medium text-slate-400 bg-white/80 border border-slate-200 rounded">
                  ⌘K
                </kbd>
              )}
            </div>

            {/* Live Global Search Results Popover */}
            {searchFocused && trimmedQuery.length > 0 && (
              <div className="absolute left-0 right-0 mt-2 bg-white rounded-2xl shadow-elevated border border-slate-200/90 overflow-hidden z-50 animate-scale-in">
                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                  {matchedCampaigns.length > 0 && (
                    <div className="p-2">
                      <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Outreach &amp; Campaigns
                      </div>
                      {matchedCampaigns.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSearchFocused(false);
                            navigate(`/campaigns/${c.id}`);
                          }}
                          className="w-full px-2.5 py-2 rounded-lg hover:bg-slate-50 flex items-center justify-between text-left transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 truncate">
                              {c.name}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {c.summary?.recipients ?? 0} recipients
                            </div>
                          </div>
                          <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-600 capitalize">
                            {c.status}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {matchedContacts.length > 0 && (
                    <div className="p-2">
                      <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Contacts
                      </div>
                      {matchedContacts.map((ct) => (
                        <button
                          key={ct.id}
                          type="button"
                          onClick={() => {
                            setSearchFocused(false);
                            navigate(`/contacts/${ct.id}`);
                          }}
                          className="w-full px-2.5 py-2 rounded-lg hover:bg-slate-50 flex items-center justify-between text-left transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 truncate">
                              {ct.name || ct.email}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">{ct.email}</div>
                          </div>
                          <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-blue-50 text-[#0b57d0] capitalize">
                            {ct.stage}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {matchedCampaigns.length === 0 && matchedContacts.length === 0 && (
                    <div className="p-4 text-xs text-slate-500 text-center">
                      Press Enter to search outreach for &ldquo;{trimmedQuery}&rdquo;
                    </div>
                  )}
                </div>
              </div>
            )}
          </form>
        </div>

        {/* Right: Mobile Search Toggle + Profile Menu */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMobileSearchOpen((v) => !v)}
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

      {/* Expandable Mobile Search Strip */}
      {mobileSearchOpen && (
        <div className="md:hidden bg-white border-b border-slate-200 px-3 py-2 z-20 animate-enter">
          <form onSubmit={handleGlobalSearchSubmit} className="flex items-center gap-2">
            <input
              type="search"
              value={globalQuery}
              onChange={(e) => setGlobalQuery(e.target.value)}
              placeholder="Search mail merges, campaigns, or contacts..."
              autoFocus
              className="flex-1 px-3.5 py-2 text-xs bg-[#eef3fb] border border-slate-200 rounded-full focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            />
            <button
              type="submit"
              className="px-3.5 py-2 rounded-full bg-slate-900 text-white text-xs font-semibold"
            >
              Search
            </button>
          </form>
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
