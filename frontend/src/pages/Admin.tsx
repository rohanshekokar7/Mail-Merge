import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getAdminStats,
  listAdminUsers,
  createAdminUser,
  updateAdminUser,
  deleteAdminUser,
  listAllMailMerges,
} from '../api';
import type { AdminUserItem, AdminMailMergeAuditItem } from '../types';
import { Link } from 'react-router-dom';

export default function Admin() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'users' | 'merges'>('users');
  const [search, setSearch] = useState('');

  // Modals state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');
  const [newSenderName, setNewSenderName] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  // Password reset modal state
  const [resetUser, setResetUser] = useState<AdminUserItem | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');

  // Fetch stats, users, merges
  const { data: stats, isLoading: statsLoading } = useQuery({
    queryKey: ['admin-stats'],
    queryFn: getAdminStats,
  });

  const { data: users = [], isLoading: usersLoading } = useQuery({
    queryKey: ['admin-users'],
    queryFn: listAdminUsers,
  });

  const { data: merges = [], isLoading: mergesLoading } = useQuery<AdminMailMergeAuditItem[]>({
    queryKey: ['admin-merges'],
    queryFn: () => listAllMailMerges(150),
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: createAdminUser,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
      setShowCreateModal(false);
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setNewSenderName('');
      setModalError(null);
    },
    onError: (err: any) => {
      const d = err?.response?.data?.detail;
      setModalError(typeof d === 'string' ? d : 'Failed to create user.');
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ userId, data }: { userId: number; data: any }) =>
      updateAdminUser(userId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
      setResetUser(null);
      setResetPasswordVal('');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteAdminUser,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
    },
  });

  const handleCreateUser = (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    createMutation.mutate({
      email: newEmail.trim(),
      name: newName.trim(),
      password: newPassword.trim() || undefined,
      role: newRole,
      sender_name: newSenderName.trim() || undefined,
    });
  };

  const handleResetPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUser || !resetPasswordVal.trim()) return;
    updateMutation.mutate({
      userId: resetUser.id,
      data: { reset_password: resetPasswordVal.trim() },
    });
  };

  const filteredUsers = users.filter((u) => {
    const term = search.toLowerCase();
    return (
      u.name.toLowerCase().includes(term) ||
      u.email.toLowerCase().includes(term) ||
      (u.sender_name && u.sender_name.toLowerCase().includes(term))
    );
  });

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-2.5 pb-0 animate-enter">
      {/* Page Header */}
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded bg-slate-900 text-white">
              Admin Portal
            </span>
            <span className="text-xs text-slate-500 font-medium">Workspace Governance</span>
          </div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 mt-1">
            System Administration
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage authorized users, review registered sender identities, and inspect organization-wide mail merges
          </p>
        </div>

        <button
          onClick={() => {
            setShowCreateModal(true);
            setModalError(null);
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
          </svg>
          <span>Provision New User</span>
        </button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 shrink-0">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Registered Accounts
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5">
            {statsLoading ? '...' : stats?.users.total ?? 0}
          </div>
          <div className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
            <span>{stats?.users.active ?? 0} active senders</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Complete Outreach
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5">
            {statsLoading ? '...' : stats?.merges.total_campaigns ?? 0}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {stats?.deliveries.opened ?? 0} seen / {stats?.deliveries.replied ?? 0} replied
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Complete Mails Sent
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5">
            {statsLoading ? '...' : stats?.deliveries.sent ?? 0}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {stats?.deliveries.pending ?? 0} pending / {stats?.deliveries.failed ?? 0} failed
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Delivery Success Rate
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5">
            {statsLoading ? '...' : `${(stats?.deliveries.delivery_rate ?? 100).toFixed(1)}%`}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Out of {stats?.deliveries.total ?? 0} total queued
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="surface-card bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden flex-1 min-h-[360px] flex flex-col">
        <div className="flex border-b border-slate-200 px-4 sm:px-5 pt-3 gap-6 shrink-0">
          <button
            onClick={() => setActiveTab('users')}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
              activeTab === 'users'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-600'
            }`}
          >
            <span>User Management & Senders</span>
            <span className="px-1.5 py-0.2 rounded text-[11px] bg-slate-100 text-slate-600 font-mono">
              {users.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('merges')}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
              activeTab === 'merges'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-600'
            }`}
          >
            <span>Organization Mail Merge Log</span>
            <span className="px-1.5 py-0.2 rounded text-[11px] bg-slate-100 text-slate-600 font-mono">
              {merges.length}
            </span>
          </button>
        </div>

        {/* Tab 1: Users */}
        {activeTab === 'users' && (
          <div className="p-4 sm:p-5 flex-1 min-h-0 flex flex-col">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mb-3 shrink-0">
              <div className="w-full sm:w-72">
                <input
                  type="text"
                  placeholder="Filter by name, email, or sender..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-slate-900"
                />
              </div>
              <div className="text-xs text-slate-500">
                Registered emails below are strictly bound as the sender identity for their respective outbound emails.
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-semibold">
                  <tr>
                    <th className="py-3 px-4">User Details</th>
                    <th className="py-3 px-4">Registered Sender Email</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-center">Outreach</th>
                    <th className="py-3 px-4 text-center">Mails Sent</th>
                    <th className="py-3 px-4 text-center">Seen / Replied</th>
                    <th className="py-3 px-4">Joined</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usersLoading ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-400">
                        Loading directory...
                      </td>
                    </tr>
                  ) : filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-400">
                        No registered users found matching "{search}".
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/50">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{u.name}</div>
                          {u.sender_name && (
                            <div className="text-[11px] text-slate-400">
                              Display: "{u.sender_name}"
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-700">
                          {u.email}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider ${
                              u.role === 'admin'
                                ? 'bg-slate-900 text-white'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            {u.role}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                              u.is_active
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                u.is_active ? 'bg-emerald-500' : 'bg-rose-500'
                              }`}
                            ></span>
                            {u.is_active ? 'Active' : 'Disabled'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center font-semibold text-slate-700">
                          {u.campaigns_count}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span className="font-bold text-slate-900">{u.mails_sent ?? 0}</span>
                          {((u.mails_pending ?? 0) > 0 || (u.mails_failed ?? 0) > 0) && (
                            <div className="text-[10px] text-slate-400">
                              {u.mails_pending ?? 0}p / {u.mails_failed ?? 0}f
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center text-slate-600">
                          <span className="text-emerald-700 font-medium">{u.mails_opened ?? 0}</span>
                          <span className="text-slate-300 mx-1">/</span>
                          <span className="text-amber-700 font-medium">{u.mails_replied ?? 0}</span>
                        </td>
                        <td className="py-3 px-4 text-slate-500">
                          {new Date(u.created_at).toLocaleDateString()}
                        </td>
                        <td className="py-3 px-4 text-right space-x-2">
                          <button
                            onClick={() =>
                              updateMutation.mutate({
                                userId: u.id,
                                data: { is_active: !u.is_active },
                              })
                            }
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline"
                          >
                            {u.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            onClick={() =>
                              updateMutation.mutate({
                                userId: u.id,
                                data: { role: u.role === 'admin' ? 'user' : 'admin' },
                              })
                            }
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline"
                          >
                            {u.role === 'admin' ? 'Demote' : 'Make Admin'}
                          </button>
                          <button
                            onClick={() => {
                              setResetUser(u);
                              setResetPasswordVal('');
                            }}
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline"
                          >
                            Reset Password
                          </button>
                          {u.id !== 1 && (
                            <button
                              onClick={() => {
                                if (
                                  confirm(
                                    `Are you sure you want to delete user ${u.email}? This action cannot be undone.`
                                  )
                                ) {
                                  deleteMutation.mutate(u.id);
                                }
                              }}
                              className="text-[11px] font-medium text-rose-600 hover:text-rose-800 underline"
                            >
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 2: Mail Merge Audit */}
        {activeTab === 'merges' && (
          <div className="p-4 sm:p-5 flex-1 min-h-0 flex flex-col">
            <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-semibold">
                  <tr>
                    <th className="py-3 px-4">Mail Merge Title</th>
                    <th className="py-3 px-4">Registered Owner</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-center">Total Recipients</th>
                    <th className="py-3 px-4 text-center">Sent</th>
                    <th className="py-3 px-4 text-center">Seen</th>
                    <th className="py-3 px-4 text-center">Replied</th>
                    <th className="py-3 px-4 text-center">Pending</th>
                    <th className="py-3 px-4 text-center">Failed</th>
                    <th className="py-3 px-4">Initiated</th>
                    <th className="py-3 px-4 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mergesLoading ? (
                    <tr>
                      <td colSpan={11} className="py-8 text-center text-slate-400">
                        Loading organization mail merges...
                      </td>
                    </tr>
                  ) : merges.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-8 text-center text-slate-400">
                        No mail merges have been executed yet.
                      </td>
                    </tr>
                  ) : (
                    merges.map((m) => (
                      <tr key={m.campaign_id} className="hover:bg-slate-50/50">
                        <td className="py-3 px-4 font-semibold text-slate-900">
                          {m.campaign_name}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-800">
                            {m.user_name || 'System / Default'}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {m.user_email || 'Default System Relay'}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-slate-100 text-slate-700 border border-slate-200">
                            {m.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center font-semibold text-slate-700">
                          {m.total_recipients}
                        </td>
                        <td className="py-3 px-4 text-center font-medium text-emerald-700">
                          {m.sent_count}
                        </td>
                        <td className="py-3 px-4 text-center font-medium text-blue-700">
                          {m.opened_count ?? 0}
                        </td>
                        <td className="py-3 px-4 text-center font-medium text-amber-700">
                          {m.replied_count ?? 0}
                        </td>
                        <td className="py-3 px-4 text-center font-medium text-slate-600">
                          {m.pending_count}
                        </td>
                        <td className="py-3 px-4 text-center font-medium text-rose-700">
                          {m.failed_count}
                        </td>
                        <td className="py-3 px-4 text-slate-500">
                          {new Date(m.created_at).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <Link
                            to={`/campaigns/${m.campaign_id}`}
                            className="text-[11px] font-semibold text-[#0b57d0] hover:underline"
                          >
                            Report
                          </Link>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Modal: Provision User */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-2 sm:p-3.5">
          <div className="bg-white rounded-2xl shadow-elevated max-w-md w-full max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200 animate-scale-in">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold">
                Provision New User Account
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-300 hover:text-white p-1 rounded-md hover:bg-white/10 cursor-pointer"
                aria-label="Close"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="flex flex-col flex-1 min-h-0">
              <div className="p-5 space-y-3.5 overflow-y-auto flex-1 min-h-0">
                <p className="text-xs text-slate-500">
                  Add a new registered user. Outgoing emails will be dispatched using their registered email identity.
                </p>

                {modalError && (
                  <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
                    {modalError}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Eleanor Rigby"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    Registered Email Address (Sender ID)
                  </label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="eleanor@company.com"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    Sender Display Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={newSenderName}
                    onChange={(e) => setNewSenderName(e.target.value)}
                    placeholder="e.g. Eleanor from Ops"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    Temporary Password (Optional for Google Sign-In)
                  </label>
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Leave blank if using Sign in with Google"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    System Role
                  </label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-slate-900"
                  >
                    <option value="user">Standard User (Mail Merge Access)</option>
                    <option value="admin">Administrator (Full System Control)</option>
                  </select>
                </div>
              </div>

              <div className="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-200/60 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {createMutation.isPending ? 'Provisioning...' : 'Provision User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Reset Password */}
      {resetUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-2 sm:p-3.5">
          <div className="bg-white rounded-2xl shadow-elevated max-w-sm w-full max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200 animate-scale-in">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold">Reset Password</h3>
              <button
                type="button"
                onClick={() => setResetUser(null)}
                className="text-slate-300 hover:text-white p-1 rounded-md hover:bg-white/10 cursor-pointer"
                aria-label="Close"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={handleResetPassword} className="flex flex-col flex-1 min-h-0">
              <div className="p-5 space-y-3.5 overflow-y-auto flex-1 min-h-0">
                <p className="text-xs text-slate-500">
                  Set a new password for{' '}
                  <span className="font-semibold text-slate-800">{resetUser.email}</span>.
                </p>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    New Password
                  </label>
                  <input
                    type="password"
                    required
                    value={resetPasswordVal}
                    onChange={(e) => setResetPasswordVal(e.target.value)}
                    placeholder="Minimum 4 characters"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-slate-900"
                  />
                </div>
              </div>

              <div className="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setResetUser(null)}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-200/60 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateMutation.isPending}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {updateMutation.isPending ? 'Saving...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
