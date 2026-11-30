import { useState, useRef, useEffect } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import Sidebar from './components/Sidebar';
import { useAuth } from './context/AuthContext';

export default function App() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div className="h-screen flex flex-col bg-[#f6f8fc] overflow-hidden">
      {/* Top Header Bar (stays fixed at top) */}
      <header className="relative z-20 h-20 shrink-0 bg-white px-4 sm:px-6 flex items-center justify-between border-b border-slate-200/80 select-none">
        {/* Left: Official E-Cell IIT Kharagpur Black Logo + MailMerge (click to go home) */}
        <button
          type="button"
          onClick={() => navigate('/')}
          className="flex items-center gap-3.5 cursor-pointer hover:opacity-85 transition-opacity text-left"
          title="Go to Home"
        >
          <img
            src="/ecell-logo-black.png"
            alt="Entrepreneurship Cell, IIT Kharagpur"
            className="h-11 sm:h-12 w-auto max-w-[280px] object-contain"
          />
          <div className="h-7 w-px bg-slate-200 mx-1 hidden sm:block" />
          <span className="text-base sm:text-lg font-bold text-slate-900 hidden sm:inline tracking-tight">MailMerge</span>
        </button>

        {/* Center: Refined Gmail Search Bar */}
        <div className="flex-1 max-w-2xl mx-6 hidden md:block">
          <div className="relative flex items-center w-full bg-[#eef3fb] hover:bg-[#e7eef9] focus-within:bg-white border border-slate-200/80 focus-within:border-slate-300 focus-within:shadow-md rounded-full px-5 py-3 transition-all duration-150">
            <svg className="w-5 h-5 text-slate-500 mr-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              placeholder="Search mail, campaigns, or contacts..."
              className="w-full bg-transparent text-base text-slate-800 placeholder-slate-400 focus:outline-none"
            />
          </div>
        </div>

        {/* Right: User Name + Avatar Circle with Dropdown (Profiles & Logout) */}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setProfileMenuOpen((prev) => !prev)}
            className="flex items-center gap-2.5 pl-3 pr-1.5 py-1 rounded-full hover:bg-slate-100 transition-colors cursor-pointer"
            title={user?.email || 'Account'}
            aria-expanded={profileMenuOpen}
            aria-haspopup="menu"
          >
            <span className="text-sm font-semibold text-slate-800 hidden sm:inline">
              {user?.name || 'Administrator'}
            </span>
            <span className="w-9 h-9 rounded-full bg-slate-900 text-white font-semibold text-sm flex items-center justify-center shadow-xs">
              {user?.name ? user.name[0].toUpperCase() : 'A'}
            </span>
          </button>

          {profileMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 mt-2 w-48 bg-white rounded-xl shadow-lg border border-slate-200 py-1.5 z-50"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProfileMenuOpen(false);
                  navigate('/settings');
                }}
                className="w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                </svg>
                <span className="font-medium">Profiles</span>
              </button>

              <div className="my-1 border-t border-slate-100" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProfileMenuOpen(false);
                  logout();
                  navigate('/login');
                }}
                className="w-full px-4 py-2 text-left text-sm text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <svg className="w-4 h-4 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
                </svg>
                <span className="font-medium">Logout</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Container: Sidebar + Active View */}
      <div className="relative z-10 flex-1 flex overflow-hidden">
        <Sidebar />
        <main className="flex-1 p-6 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
