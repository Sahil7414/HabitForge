import { useState, useEffect, useCallback } from 'react';
import AppLayout from '../components/AppLayout';
import { adminAPI } from '../services/api';
import { useAuth } from '../context/AuthContext';
import {
  Shield,
  Users,
  UserCheck,
  UserX,
  Crown,
  Search,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Unlock,
  Sparkles,
  Eye,
  X,
  Award,
  FileText,
  History,
  Clock,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

export default function Admin() {
  const { user: currentUser } = useAuth();
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [actionLoading, setActionLoading] = useState(null);
  const [feedbackMessage, setFeedbackMessage] = useState(null);

  // Modal states
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    type: 'block', // 'block' | 'unblock'
    user: null,
  });

  const [detailsModal, setDetailsModal] = useState({
    isOpen: false,
    user: null,
    loading: false,
    data: null,
  });

  // Top-level admin section tabs
  const [activeTab, setActiveTab] = useState('users'); // 'users' | 'refunds' | 'audit'

  // Refund Requests state
  const [refundRequests, setRefundRequests] = useState([]);
  const [refundFilter, setRefundFilter] = useState('all');
  const [loadingRefunds, setLoadingRefunds] = useState(false);
  const [refundError, setRefundError] = useState(null);
  const [refundModal, setRefundModal] = useState({ isOpen: false, request: null });
  const [adminResponse, setAdminResponse] = useState('');
  const [refundConfirm, setRefundConfirm] = useState(null); // 'approved' | 'rejected' | null
  const [decidingId, setDecidingId] = useState(null);

  // Subscription Controls state (inside User Details Modal)
  const [subDurationDays, setSubDurationDays] = useState(7);
  const [subReason, setSubReason] = useState('');
  const [subConfirmAction, setSubConfirmAction] = useState(null); // 'grant_premium' | 'revoke_admin_premium' | 'switch_to_free' | null
  const [subLoading, setSubLoading] = useState(false);

  // Audit Logs state
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditPage, setAuditPage] = useState(1);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditUserFilter, setAuditUserFilter] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);

  const fetchRefundRequests = useCallback(async (statusOverride = refundFilter) => {
    setLoadingRefunds(true);
    setRefundError(null);
    try {
      const res = await adminAPI.getRefundRequests(statusOverride);
      setRefundRequests(res.data?.refundRequests || []);
    } catch (err) {
      setRefundError(err.response?.data?.message || 'Failed to load refund requests.');
    } finally {
      setLoadingRefunds(false);
    }
  }, [refundFilter]);

  const fetchAuditLogs = useCallback(async (pageNum = auditPage, userIdFilter = auditUserFilter) => {
    setLoadingAudit(true);
    try {
      const params = { page: pageNum, limit: 15 };
      if (userIdFilter.trim()) params.targetUserId = userIdFilter.trim();
      const res = await adminAPI.getAuditLogs(params);
      setAuditLogs(res.data?.logs || []);
      setAuditTotal(res.data?.pagination?.total || 0);
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.response?.data?.message || 'Failed to load audit logs.',
      });
    } finally {
      setLoadingAudit(false);
    }
  }, [auditPage, auditUserFilter]);

  const fetchAdminData = useCallback(async () => {
    setLoading(true);
    try {
      const [overviewRes, usersRes] = await Promise.all([
        adminAPI.getOverview(),
        adminAPI.getUsers({
          q: searchQuery,
          role: roleFilter,
          status: statusFilter,
        }),
      ]);

      if (overviewRes.data) setOverview(overviewRes.data);
      if (usersRes.data?.users) setUsers(usersRes.data.users);
    } catch (err) {
      console.error('[Admin Panel Fetch Error]', err);
    } finally {
      setLoading(false);
    }
  }, [searchQuery, roleFilter, statusFilter]);

  useEffect(() => {
    fetchAdminData();
  }, [fetchAdminData]);

  useEffect(() => {
    if (activeTab === 'refunds') {
      fetchRefundRequests(refundFilter);
    } else if (activeTab === 'audit') {
      fetchAuditLogs(auditPage, auditUserFilter);
    }
  }, [activeTab, refundFilter, auditPage, auditUserFilter, fetchRefundRequests, fetchAuditLogs]);

  async function executeRefundDecision(decision) {
    const reqItem = refundModal.request;
    if (!reqItem || decidingId) return;
    setDecidingId(reqItem.id);
    try {
      const res = await adminAPI.decideRefundRequest(reqItem.id, {
        decision,
        adminResponse: adminResponse.trim() || undefined,
      });
      setFeedbackMessage({
        type: 'success',
        text: res.data?.message || `Refund request ${decision}.`,
      });
      setRefundConfirm(null);
      setRefundModal({ isOpen: false, request: null });
      setAdminResponse('');
      await fetchRefundRequests(refundFilter);
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.response?.data?.message || 'Failed to process refund decision.',
      });
      setRefundConfirm(null);
    } finally {
      setDecidingId(null);
    }
  }

  async function executeSubscriptionAction(action) {
    const targetUser = detailsModal.data?.user || detailsModal.user;
    if (!targetUser || subLoading) return;
    if (!subReason.trim()) {
      setFeedbackMessage({ type: 'error', text: 'A reason is required for all subscription changes.' });
      return;
    }
    setSubLoading(true);
    try {
      const payload = { action, reason: subReason.trim() };
      if (action === 'grant_premium') {
        payload.durationDays = Number(subDurationDays);
      }
      const res = await adminAPI.updateUserSubscription(targetUser.id, payload);
      setFeedbackMessage({
        type: 'success',
        text: res.data?.message || 'Subscription updated successfully.',
      });
      setSubConfirmAction(null);
      setSubReason('');

      const [detailRes] = await Promise.all([
        adminAPI.getUserDetails(targetUser.id),
        fetchAdminData(),
      ]);
      if (detailRes.data) {
        setDetailsModal((prev) => ({ ...prev, data: detailRes.data }));
      }
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.response?.data?.message || 'Failed to update subscription.',
      });
      setSubConfirmAction(null);
    } finally {
      setSubLoading(false);
    }
  }

  function requestToggleStatus(targetUser) {
    if (targetUser.email?.toLowerCase() === 'sahiljadhav7414@gmail.com') {
      setFeedbackMessage({ type: 'error', text: 'Cannot alter status of Master Administrator.' });
      return;
    }

    const actionType = targetUser.status === 'blocked' ? 'unblock' : 'block';
    setConfirmModal({
      isOpen: true,
      type: actionType,
      user: targetUser,
    });
  }

  async function executeToggleUserStatus() {
    const targetUser = confirmModal.user;
    if (!targetUser) return;

    const newStatus = confirmModal.type === 'unblock' ? 'active' : 'blocked';
    setActionLoading(targetUser.id);
    try {
      const res = await adminAPI.updateUserStatus(targetUser.id, newStatus);
      setFeedbackMessage({
        type: 'success',
        text: res.data?.message || `User ${targetUser.name} marked as ${newStatus}.`,
      });

      // Update local state
      setUsers((prev) =>
        prev.map((u) => (u.id === targetUser.id ? { ...u, status: newStatus } : u))
      );

      if (detailsModal.isOpen && detailsModal.data?.user?.id === targetUser.id) {
        setDetailsModal((prev) => ({
          ...prev,
          data: {
            ...prev.data,
            user: { ...prev.data.user, status: newStatus },
          },
        }));
      }

      if (overview?.metrics) {
        setOverview((prev) => ({
          ...prev,
          metrics: {
            ...prev.metrics,
            activeUsers:
              newStatus === 'active'
                ? prev.metrics.activeUsers + 1
                : prev.metrics.activeUsers - 1,
            blockedUsers:
              newStatus === 'blocked'
                ? prev.metrics.blockedUsers + 1
                : prev.metrics.blockedUsers - 1,
          },
        }));
      }
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.response?.data?.message || 'Failed to update user status.',
      });
    } finally {
      setActionLoading(null);
      setConfirmModal({ isOpen: false, type: 'block', user: null });
    }
  }

  async function openUserDetails(targetUser) {
    setDetailsModal({
      isOpen: true,
      user: targetUser,
      loading: true,
      data: null,
    });

    try {
      const res = await adminAPI.getUserDetails(targetUser.id);
      setDetailsModal({
        isOpen: true,
        user: targetUser,
        loading: false,
        data: res.data,
      });
    } catch (err) {
      console.error('[Get User Details Error]', err);
      setDetailsModal((prev) => ({
        ...prev,
        loading: false,
      }));
    }
  }

  const metrics = overview?.metrics || {
    totalUsers: users.length,
    activeUsers: users.filter((u) => u.status !== 'blocked').length,
    blockedUsers: users.filter((u) => u.status === 'blocked').length,
    premiumUsers: users.filter((u) => u.isPremium && u.status !== 'blocked').length,
    totalCompletions: 0,
    totalPlatformXP: 0,
  };

  return (
    <AppLayout>
      <div className="max-w-7xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-6 sm:space-y-8">
        {/* Header Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/5 pb-6">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="px-2.5 py-0.5 rounded-full bg-[#ffb95f]/20 border border-[#ffb95f]/40 text-[#ffb95f] text-[10px] font-extrabold font-geist tracking-wider uppercase flex items-center gap-1">
                <Shield className="w-3 h-3" /> Master Control
              </span>
              <span className="text-xs text-[#cbc3d7] font-geist">• Administrator Portal</span>
            </div>
            <h1 className="text-3xl sm:text-4xl font-extrabold font-geist text-white tracking-tight flex items-center gap-3">
              Platform Administration <Crown className="w-7 h-7 text-[#ffb95f]" />
            </h1>
            <p className="text-xs sm:text-sm text-[#cbc3d7] font-inter mt-1">
              Authenticated Administrator: <strong className="text-white">{currentUser?.email}</strong>
            </p>
          </div>
        </div>

        {/* Feedback Alert Toast */}
        <AnimatePresence>
          {feedbackMessage && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className={`p-4 rounded-2xl border flex items-center justify-between text-xs font-geist shadow-xl ${
                feedbackMessage.type === 'error'
                  ? 'bg-red-500/10 border-red-500/30 text-red-300'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              }`}
            >
              <div className="flex items-center gap-2">
                {feedbackMessage.type === 'error' ? (
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                )}
                <span>{feedbackMessage.text}</span>
              </div>
              <button
                onClick={() => setFeedbackMessage(null)}
                className="text-xs opacity-70 hover:opacity-100 cursor-pointer ml-4"
              >
                ✕
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 5 KPI Metric Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          <div className="bg-[#1f1f22] border border-white/5 rounded-2xl p-4 flex items-center justify-between shadow-lg">
            <div>
              <span className="text-[11px] font-bold font-geist text-[#cbc3d7] uppercase">
                Total Users
              </span>
              <div className="text-2xl font-extrabold font-geist text-white mt-1">
                {metrics.totalUsers}
              </div>
            </div>
            <Users className="w-6 h-6 text-[#a078ff]" />
          </div>

          <div className="bg-[#1f1f22] border border-emerald-500/20 rounded-2xl p-4 flex items-center justify-between shadow-lg">
            <div>
              <span className="text-[11px] font-bold font-geist text-emerald-400 uppercase">
                Active Users
              </span>
              <div className="text-2xl font-extrabold font-geist text-emerald-400 mt-1">
                {metrics.activeUsers}
              </div>
            </div>
            <UserCheck className="w-6 h-6 text-emerald-400" />
          </div>

          <div className="bg-[#1f1f22] border border-red-500/20 rounded-2xl p-4 flex items-center justify-between shadow-lg">
            <div>
              <span className="text-[11px] font-bold font-geist text-red-400 uppercase">
                Blocked Users
              </span>
              <div className="text-2xl font-extrabold font-geist text-red-400 mt-1">
                {metrics.blockedUsers}
              </div>
            </div>
            <UserX className="w-6 h-6 text-red-400" />
          </div>

          <div className="bg-[#1f1f22] border border-[#ffb95f]/20 rounded-2xl p-4 flex items-center justify-between shadow-lg">
            <div>
              <span className="text-[11px] font-bold font-geist text-[#ffb95f] uppercase">
                PRO Subscribers
              </span>
              <div className="text-2xl font-extrabold font-geist text-[#ffb95f] mt-1">
                {metrics.premiumUsers}
              </div>
            </div>
            <Crown className="w-6 h-6 text-[#ffb95f]" />
          </div>

          <div className="bg-[#1f1f22] border border-white/5 rounded-2xl p-4 flex items-center justify-between shadow-lg col-span-2 sm:col-span-1">
            <div>
              <span className="text-[11px] font-bold font-geist text-[#d0bcff] uppercase">
                Total Completions
              </span>
              <div className="text-2xl font-extrabold font-geist text-[#d0bcff] mt-1">
                {metrics.totalCompletions?.toLocaleString() || 0}
              </div>
            </div>
            <Sparkles className="w-6 h-6 text-[#d0bcff]" />
          </div>
        </div>

        {/* Section Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 bg-[#1f1f22] p-1.5 rounded-2xl border border-white/5 w-fit">
          <button
            onClick={() => setActiveTab('users')}
            className={`px-4 py-2 rounded-xl text-xs font-bold font-geist flex items-center gap-2 transition-all cursor-pointer ${
              activeTab === 'users'
                ? 'bg-[#a078ff] text-[#340080] shadow-md'
                : 'text-[#cbc3d7] hover:text-white'
            }`}
          >
            <Users className="w-4 h-4" /> User Directory
          </button>
          <button
            onClick={() => setActiveTab('refunds')}
            className={`px-4 py-2 rounded-xl text-xs font-bold font-geist flex items-center gap-2 transition-all cursor-pointer ${
              activeTab === 'refunds'
                ? 'bg-[#a078ff] text-[#340080] shadow-md'
                : 'text-[#cbc3d7] hover:text-white'
            }`}
          >
            <FileText className="w-4 h-4" /> Refund Requests
          </button>
          <button
            onClick={() => setActiveTab('audit')}
            className={`px-4 py-2 rounded-xl text-xs font-bold font-geist flex items-center gap-2 transition-all cursor-pointer ${
              activeTab === 'audit'
                ? 'bg-[#a078ff] text-[#340080] shadow-md'
                : 'text-[#cbc3d7] hover:text-white'
            }`}
          >
            <History className="w-4 h-4" /> Audit Logs
          </button>
        </div>

        {/* User Management Section */}
        {activeTab === 'users' && (
        <div className="bg-[#1f1f22] border border-white/5 rounded-3xl p-6 space-y-6 shadow-2xl">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/5 pb-4">
            <div>
              <h2 className="text-xl font-bold font-geist text-white flex items-center gap-2">
                <Users className="w-5 h-5 text-[#a078ff]" /> User Directory & Role Controls
              </h2>
              <p className="text-xs text-[#cbc3d7] font-inter mt-0.5">
                Manage registered user permissions, roles, and account statuses.
              </p>
            </div>

            {/* Filters & Search */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#cbc3d7] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search name or email..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 pr-4 py-2 rounded-xl bg-[#131316] border border-white/10 text-white text-xs font-inter outline-none focus:border-[#d0bcff]/50 w-56"
                />
              </div>

              {/* Status Filter Tabs */}
              <div className="flex items-center bg-[#131316] p-1 rounded-xl border border-white/10">
                <button
                  onClick={() => setStatusFilter('all')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold font-geist transition-all cursor-pointer ${
                    statusFilter === 'all'
                      ? 'bg-[#a078ff] text-[#340080]'
                      : 'text-[#cbc3d7] hover:text-white'
                  }`}
                >
                  All ({metrics.totalUsers})
                </button>
                <button
                  onClick={() => setStatusFilter('active')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold font-geist transition-all cursor-pointer ${
                    statusFilter === 'active'
                      ? 'bg-emerald-500 text-black'
                      : 'text-[#cbc3d7] hover:text-emerald-400'
                  }`}
                >
                  Active ({metrics.activeUsers})
                </button>
                <button
                  onClick={() => setStatusFilter('blocked')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold font-geist transition-all cursor-pointer ${
                    statusFilter === 'blocked'
                      ? 'bg-red-500 text-white'
                      : 'text-[#cbc3d7] hover:text-red-400'
                  }`}
                >
                  Blocked ({metrics.blockedUsers})
                </button>
              </div>

              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="px-3 py-2 rounded-xl bg-[#131316] border border-white/10 text-white text-xs font-geist outline-none cursor-pointer"
              >
                <option value="all">All Roles</option>
                <option value="admin">Admins Only</option>
                <option value="user">Users Only</option>
              </select>
            </div>
          </div>

          {/* User Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/5 text-[11px] font-bold font-geist text-[#cbc3d7] uppercase tracking-wider">
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Level / XP</th>
                  <th className="py-3 px-4">Auth</th>
                  <th className="py-3 px-4 text-right w-44">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-xs font-geist">
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#cbc3d7]">
                      No users match the specified search or filter criteria.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => {
                    const isMasterAdmin = u.email?.toLowerCase() === 'sahiljadhav7414@gmail.com';
                    const isBlocked = u.status === 'blocked';

                    return (
                      <tr key={u.id} className="hover:bg-white/[0.02] transition-colors">
                        {/* User info */}
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3">
                            <div className="w-9 h-9 rounded-xl bg-[#353438] flex items-center justify-center font-bold text-white text-sm shrink-0">
                              {u.name ? u.name[0].toUpperCase() : 'U'}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <button
                                  onClick={() => openUserDetails(u)}
                                  className="font-bold text-white hover:text-[#d0bcff] transition-colors truncate text-left cursor-pointer"
                                >
                                  {u.name}
                                </button>
                                {u.isPremium && (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] font-extrabold bg-[#ffb95f]/20 text-[#ffb95f] border border-[#ffb95f]/30">
                                    PRO
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-[#cbc3d7] truncate block font-inter">
                                {u.email}
                              </span>
                            </div>
                          </div>
                        </td>

                        {/* Role */}
                        <td className="py-3.5 px-4">
                          {u.role === 'admin' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#a078ff]/20 text-[#d0bcff] border border-[#d0bcff]/40 font-extrabold text-[10px] uppercase">
                              <Crown className="w-3 h-3 text-[#ffb95f]" /> Admin
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-white/5 text-[#cbc3d7] font-medium text-[10px] uppercase">
                              User
                            </span>
                          )}
                        </td>

                        {/* Status */}
                        <td className="py-3.5 px-4">
                          {isBlocked ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/20 text-red-400 border border-red-500/40 font-bold text-[10px] uppercase">
                              <Lock className="w-3 h-3" /> Blocked
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-bold text-[10px] uppercase">
                              <CheckCircle2 className="w-3 h-3" /> Active
                            </span>
                          )}
                        </td>

                        {/* Level / XP */}
                        <td className="py-3.5 px-4 text-[#cbc3d7]">
                          <div className="font-bold text-white">Level {u.level || 1}</div>
                          <span className="text-[11px] text-[#ffb95f] font-mono">
                            {(u.xp || 0).toLocaleString()} XP
                          </span>
                        </td>

                        {/* Auth Provider */}
                        <td className="py-3.5 px-4">
                          <span className="px-2 py-0.5 rounded bg-[#131316] border border-white/5 text-[10px] text-[#cbc3d7] uppercase font-mono">
                            {u.authProvider || 'local'}
                          </span>
                        </td>

                        {/* Actions */}
                        <td className="py-3.5 px-4 text-right align-middle w-44">
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              onClick={() => openUserDetails(u)}
                              className="admin-action-btn-view h-8 w-8 rounded-xl bg-white/5 hover:bg-white/10 text-[#cbc3d7] hover:text-white border border-white/10 inline-flex items-center justify-center shrink-0 p-0 transition-all cursor-pointer shadow-sm"
                              title="View Stored Data & Details"
                              aria-label="View user details"
                            >
                              <Eye className="w-4 h-4 shrink-0" />
                            </button>

                            {isMasterAdmin ? (
                              <span className="admin-master-badge h-8 w-28 rounded-xl bg-[#a078ff]/15 border border-[#d0bcff]/30 text-[10px] font-bold font-geist text-[#d0bcff] uppercase tracking-wider inline-flex items-center justify-center gap-1.5 shrink-0">
                                <Crown className="w-3.5 h-3.5 text-[#ffb95f]" /> Master Admin
                              </span>
                            ) : (
                              <button
                                onClick={() => requestToggleStatus(u)}
                                disabled={actionLoading === u.id}
                                className={`h-8 w-28 rounded-xl font-bold font-geist text-[11px] uppercase tracking-wider inline-flex items-center justify-center gap-1.5 shrink-0 transition-all cursor-pointer ${
                                  isBlocked
                                    ? 'admin-action-btn-unblock bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40'
                                    : 'admin-action-btn-block bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/40'
                                }`}
                              >
                                {actionLoading === u.id ? (
                                  <span>Updating...</span>
                                ) : isBlocked ? (
                                  <>
                                    <Unlock className="w-3.5 h-3.5 shrink-0" />
                                    <span>Unblock</span>
                                  </>
                                ) : (
                                  <>
                                    <Lock className="w-3.5 h-3.5 shrink-0" />
                                    <span>Block</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        )}

        {/* Refund Requests Section */}
        {activeTab === 'refunds' && (
          <div className="bg-[#1f1f22] border border-white/5 rounded-3xl p-6 space-y-6 shadow-2xl">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/5 pb-4">
              <div>
                <h2 className="text-xl font-bold font-geist text-white flex items-center gap-2">
                  <FileText className="w-5 h-5 text-[#a078ff]" /> Administrative Refund Requests
                </h2>
                <p className="text-xs text-[#cbc3d7] font-inter mt-0.5">
                  Review user refund requests. Approvals are administrative only — no Razorpay money transfer occurs.
                </p>
              </div>

              <div className="flex items-center bg-[#131316] p-1 rounded-xl border border-white/10">
                {['all', 'pending', 'approved', 'rejected'].map((st) => (
                  <button
                    key={st}
                    onClick={() => setRefundFilter(st)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold font-geist capitalize transition-all cursor-pointer ${
                      refundFilter === st
                        ? 'bg-[#a078ff] text-[#340080]'
                        : 'text-[#cbc3d7] hover:text-white'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {refundError && (
              <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                {refundError}
              </div>
            )}

            {loadingRefunds ? (
              <div className="py-12 text-center text-xs text-[#cbc3d7]">Loading refund requests...</div>
            ) : refundRequests.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#cbc3d7] bg-[#131316] rounded-2xl border border-white/5">
                No refund requests found for filter &ldquo;{refundFilter}&rdquo;.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-inter">
                  <thead>
                    <tr className="border-b border-white/10 text-[#cbc3d7] font-geist uppercase text-[10px]">
                      <th className="py-3 px-3">User</th>
                      <th className="py-3 px-3">Date</th>
                      <th className="py-3 px-3">Payment / Amount</th>
                      <th className="py-3 px-3">Reason</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-white">
                    {refundRequests.map((r) => {
                      const badgeCls =
                        r.status === 'approved'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                          : r.status === 'rejected'
                          ? 'bg-red-500/20 text-red-300 border-red-500/30'
                          : 'bg-amber-500/20 text-amber-300 border-amber-500/30';
                      return (
                        <tr key={r.id} className="hover:bg-white/5 transition-colors">
                          <td className="py-3 px-3">
                            <div className="font-bold text-white">{r.user?.name || 'User'}</div>
                            <div className="text-[11px] text-[#cbc3d7]">{r.user?.email || 'N/A'}</div>
                          </td>
                          <td className="py-3 px-3 text-[#cbc3d7] whitespace-nowrap">
                            {r.createdAt ? new Date(r.createdAt).toLocaleDateString() : 'N/A'}
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-semibold">
                              {r.amount != null ? `₹${r.amount} ${r.currency || 'INR'}` : 'General'}
                            </div>
                            <div className="text-[10px] font-mono text-[#cbc3d7]/80">
                              {r.razorpayPaymentId || 'N/A'}
                            </div>
                          </td>
                          <td className="py-3 px-3 max-w-xs truncate" title={r.reason}>
                            {r.reason}
                          </td>
                          <td className="py-3 px-3">
                            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${badgeCls}`}>
                              {r.status}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right">
                            <button
                              onClick={() => {
                                setAdminResponse(r.adminResponse || '');
                                setRefundConfirm(null);
                                setRefundModal({ isOpen: true, request: r });
                              }}
                              className="px-3 py-1.5 rounded-xl bg-[#a078ff]/15 border border-[#d0bcff]/30 text-[#d0bcff] hover:bg-[#a078ff]/25 font-bold text-[11px] cursor-pointer"
                            >
                              {r.status === 'pending' ? 'Review & Decide' : 'View Details'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Audit Logs Section (Read-only) */}
        {activeTab === 'audit' && (
          <div className="bg-[#1f1f22] border border-white/5 rounded-3xl p-6 space-y-6 shadow-2xl">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/5 pb-4">
              <div>
                <h2 className="text-xl font-bold font-geist text-white flex items-center gap-2">
                  <History className="w-5 h-5 text-[#a078ff]" /> Admin Audit Logs
                </h2>
                <p className="text-xs text-[#cbc3d7] font-inter mt-0.5">
                  Append-only administrative action trail (read-only).
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="Filter by target User ID..."
                  value={auditUserFilter}
                  onChange={(e) => {
                    setAuditPage(1);
                    setAuditUserFilter(e.target.value);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[#131316] border border-white/10 text-white text-xs font-mono outline-none focus:border-[#d0bcff]/50 w-56"
                />
              </div>
            </div>

            {loadingAudit ? (
              <div className="py-12 text-center text-xs text-[#cbc3d7]">Loading audit logs...</div>
            ) : auditLogs.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#cbc3d7] bg-[#131316] rounded-2xl border border-white/5">
                No audit log entries found.
              </div>
            ) : (
              <div className="space-y-3">
                {auditLogs.map((log) => (
                  <div
                    key={log.id || log._id}
                    className="bg-[#131316] border border-white/10 rounded-2xl p-4 space-y-2 text-xs font-inter"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-full bg-[#a078ff]/20 border border-[#d0bcff]/30 text-[#d0bcff] font-bold text-[10px] uppercase">
                          {log.action}
                        </span>
                        <span className="text-[#cbc3d7]">
                          by <strong className="text-white">{log.adminEmail}</strong>
                        </span>
                        <span className="text-[#cbc3d7]">→</span>
                        <span className="text-white font-semibold">
                          {log.targetUser?.email || log.targetUser?.id || log.targetUserId}
                        </span>
                      </div>
                      <span className="text-[11px] text-[#cbc3d7] flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {log.createdAt ? new Date(log.createdAt).toLocaleString() : 'N/A'}
                      </span>
                    </div>
                    <p className="text-white/90">
                      <span className="text-[#cbc3d7]">Reason:</span> {log.reason}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px] font-mono">
                      <div className="p-2 rounded-xl bg-white/5 text-[#cbc3d7] overflow-x-auto">
                        <span className="text-white/60 block mb-0.5">Previous:</span>
                        {JSON.stringify(log.previousState)}
                      </div>
                      <div className="p-2 rounded-xl bg-white/5 text-emerald-300 overflow-x-auto">
                        <span className="text-white/60 block mb-0.5">New:</span>
                        {JSON.stringify(log.newState)}
                      </div>
                    </div>
                  </div>
                ))}

                {/* Pagination */}
                <div className="flex items-center justify-between pt-2 text-xs text-[#cbc3d7]">
                  <span>
                    Page {auditPage} • {auditTotal} total entries
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                      disabled={auditPage <= 1}
                      className="px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> Prev
                    </button>
                    <button
                      onClick={() => setAuditPage((p) => p + 1)}
                      disabled={auditPage * 15 >= auditTotal}
                      className="px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      Next <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Confirmation Modal */}
        <AnimatePresence>
          {confirmModal.isOpen && confirmModal.user && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                className="bg-[#1f1f22] border border-white/10 rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl space-y-6"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`w-12 h-12 rounded-2xl flex items-center justify-center ${
                      confirmModal.type === 'block'
                        ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                        : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    }`}
                  >
                    {confirmModal.type === 'block' ? (
                      <Lock className="w-6 h-6" />
                    ) : (
                      <Unlock className="w-6 h-6" />
                    )}
                  </div>
                  <div>
                    <h3 className="text-xl font-bold font-geist text-white">
                      {confirmModal.type === 'block'
                        ? 'Block this account?'
                        : 'Unblock this account?'}
                    </h3>
                    <p className="text-xs text-[#cbc3d7] font-inter">
                      Target: <strong className="text-white">{confirmModal.user.name}</strong> ({confirmModal.user.email})
                    </p>
                  </div>
                </div>

                <div className="text-xs text-[#cbc3d7] font-inter leading-relaxed bg-[#131316] p-4 rounded-2xl border border-white/5">
                  {confirmModal.type === 'block' ? (
                    <span>
                      This will prevent the user from accessing HabitForge and remove them from social discovery and leaderboards. Their account and data will remain preserved and can be restored by unblocking.
                    </span>
                  ) : (
                    <span>
                      This will restore the user's access to HabitForge, leaderboards, and social features.
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    onClick={() => setConfirmModal({ isOpen: false, type: 'block', user: null })}
                    className="px-5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold font-geist text-[#cbc3d7] hover:text-white border border-white/10 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>

                  <button
                    onClick={executeToggleUserStatus}
                    disabled={actionLoading === confirmModal.user.id}
                    className={`px-5 py-2.5 rounded-xl text-xs font-bold font-geist tracking-wide uppercase transition-all shadow-lg cursor-pointer ${
                      confirmModal.type === 'block'
                        ? 'bg-red-600 hover:bg-red-500 text-white shadow-red-600/30'
                        : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/30'
                    }`}
                  >
                    {actionLoading === confirmModal.user.id
                      ? 'Processing...'
                      : confirmModal.type === 'block'
                      ? 'Block Account'
                      : 'Unblock Account'}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* User Details Inspection Modal */}
        <AnimatePresence>
          {detailsModal.isOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                className="bg-[#1f1f22] border border-white/10 rounded-3xl max-w-2xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
              >
                {/* Modal Header */}
                <div className="p-6 border-b border-white/5 flex items-center justify-between bg-[#18181b]">
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-[#a078ff] to-[#0566d9] flex items-center justify-center font-bold text-white text-lg shadow-md">
                      {detailsModal.user?.name ? detailsModal.user.name[0].toUpperCase() : 'U'}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-lg font-bold font-geist text-white">
                          {detailsModal.user?.name}
                        </h3>
                        {detailsModal.data?.user?.status === 'blocked' ? (
                          <span className="px-2 py-0.5 rounded-md bg-red-500/20 text-red-400 border border-red-500/30 text-[10px] font-bold uppercase flex items-center gap-1">
                            <Lock className="w-2.5 h-2.5" /> Blocked
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold uppercase flex items-center gap-1">
                            <CheckCircle2 className="w-2.5 h-2.5" /> Active
                          </span>
                        )}
                        {detailsModal.data?.user?.isPremium && (
                          <span className="px-2 py-0.5 rounded-md bg-[#ffb95f]/20 text-[#ffb95f] border border-[#ffb95f]/30 text-[10px] font-bold uppercase flex items-center gap-1">
                            <Crown className="w-2.5 h-2.5" /> PRO
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-[#cbc3d7] font-inter">
                        {detailsModal.user?.email} • Joined{' '}
                        {detailsModal.data?.user?.createdAt
                          ? new Date(detailsModal.data.user.createdAt).toLocaleDateString()
                          : 'Recent'}
                      </span>
                    </div>
                  </div>

                  <button
                    onClick={() => setDetailsModal({ isOpen: false, user: null, loading: false, data: null })}
                    className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-[#cbc3d7] hover:text-white transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Modal Body */}
                <div className="p-6 space-y-6 overflow-y-auto custom-scrollbar flex-1">
                  {detailsModal.loading ? (
                    <div className="py-12 flex flex-col items-center justify-center space-y-3">
                      <div className="w-8 h-8 rounded-full border-2 border-[#a078ff] border-t-transparent animate-spin" />
                      <span className="text-xs text-[#cbc3d7]">Loading complete user records...</span>
                    </div>
                  ) : detailsModal.data ? (
                    <>
                      {/* KPI Summary Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="bg-[#131316] p-3.5 rounded-2xl border border-white/5">
                          <span className="text-[10px] font-bold uppercase text-[#cbc3d7]">Level</span>
                          <div className="text-xl font-extrabold text-white mt-0.5">
                            Level {detailsModal.data.user?.level || 1}
                          </div>
                        </div>

                        <div className="bg-[#131316] p-3.5 rounded-2xl border border-white/5">
                          <span className="text-[10px] font-bold uppercase text-[#cbc3d7]">Total XP</span>
                          <div className="text-xl font-extrabold text-[#ffb95f] mt-0.5">
                            {(detailsModal.data.user?.xp || 0).toLocaleString()} XP
                          </div>
                        </div>

                        <div className="bg-[#131316] p-3.5 rounded-2xl border border-white/5">
                          <span className="text-[10px] font-bold uppercase text-[#cbc3d7]">Completions</span>
                          <div className="text-xl font-extrabold text-[#d0bcff] mt-0.5">
                            {detailsModal.data.stats?.totalCompletions || 0}
                          </div>
                        </div>

                        <div className="bg-[#131316] p-3.5 rounded-2xl border border-white/5">
                          <span className="text-[10px] font-bold uppercase text-[#cbc3d7]">Friends</span>
                          <div className="text-xl font-extrabold text-emerald-400 mt-0.5">
                            {detailsModal.data.stats?.friendsCount || 0}
                          </div>
                        </div>
                      </div>

                      {/* Admin Subscription Controls */}
                      {(() => {
                        const u = detailsModal.data.user || {};
                        const hasFutureExpiry =
                          !u.premiumExpiresAt || new Date(u.premiumExpiresAt) > new Date();
                        const isCurrentlyActive = !!u.isPremium && hasFutureExpiry;
                        const sourceLabel = !u.isPremium
                          ? 'Free Tier'
                          : u.premiumSource === 'admin'
                          ? 'Admin-granted'
                          : u.premiumSource === 'razorpay'
                          ? 'Razorpay-paid'
                          : 'Legacy / Unknown';
                        const isGrantBlocked = isCurrentlyActive && u.premiumSource !== 'admin';

                        return (
                          <div className="bg-[#131316] border border-white/10 rounded-2xl p-4 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-3">
                              <div>
                                <h4 className="text-xs font-bold uppercase font-geist text-[#d0bcff] flex items-center gap-1.5">
                                  <Crown className="w-3.5 h-3.5 text-[#ffb95f]" /> Subscription Controls
                                </h4>
                                <p className="text-[11px] text-[#cbc3d7] mt-0.5">
                                  Source: <strong className="text-white">{sourceLabel}</strong> • Status:{' '}
                                  <strong className="text-white">
                                    {isCurrentlyActive ? (u.isCancelled ? 'Cancelled (Active)' : 'Active Pro') : 'Free'}
                                  </strong>
                                </p>
                              </div>
                              <div className="text-right text-[11px] text-[#cbc3d7]">
                                <div>
                                  Start: {u.premiumSince ? new Date(u.premiumSince).toLocaleDateString() : 'N/A'}
                                </div>
                                <div>
                                  Expiry: {u.premiumExpiresAt ? new Date(u.premiumExpiresAt).toLocaleDateString() : 'N/A'}
                                </div>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <div>
                                <label className="block text-[10px] font-bold uppercase text-[#cbc3d7] mb-1">
                                  Grant Duration (Days)
                                </label>
                                <input
                                  type="number"
                                  min={1}
                                  max={365}
                                  value={subDurationDays}
                                  onChange={(e) => setSubDurationDays(e.target.value)}
                                  className="w-full px-3 py-2 rounded-xl bg-[#1f1f22] border border-white/10 text-white text-xs outline-none"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[10px] font-bold uppercase text-[#cbc3d7] mb-1">
                                  Mandatory Audit Reason
                                </label>
                                <input
                                  type="text"
                                  placeholder="Reason for subscription change..."
                                  value={subReason}
                                  onChange={(e) => setSubReason(e.target.value)}
                                  className="w-full px-3 py-2 rounded-xl bg-[#1f1f22] border border-white/10 text-white text-xs outline-none"
                                />
                              </div>
                            </div>

                            {isGrantBlocked && (
                              <p className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
                                Granting admin Premium is disabled while the user has active {sourceLabel} Premium. Use &ldquo;Switch to Free&rdquo; first if needed.
                              </p>
                            )}

                            <div className="flex flex-wrap gap-2">
                              <button
                                onClick={() => setSubConfirmAction('grant_premium')}
                                disabled={isGrantBlocked || subLoading || !subReason.trim()}
                                className="px-3.5 py-2 rounded-xl bg-[#a078ff] text-[#340080] font-bold text-xs disabled:opacity-40 cursor-pointer"
                              >
                                Grant Admin Pro
                              </button>

                              {u.premiumSource === 'admin' && (
                                <button
                                  onClick={() => setSubConfirmAction('revoke_admin_premium')}
                                  disabled={subLoading || !subReason.trim()}
                                  className="px-3.5 py-2 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-300 font-bold text-xs disabled:opacity-40 cursor-pointer"
                                >
                                  Revoke Admin Pro
                                </button>
                              )}

                              {isCurrentlyActive && (
                                <button
                                  onClick={() => setSubConfirmAction('switch_to_free')}
                                  disabled={subLoading || !subReason.trim()}
                                  className="px-3.5 py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 font-bold text-xs disabled:opacity-40 cursor-pointer"
                                >
                                  Switch to Free
                                </button>
                              )}
                            </div>

                            {subConfirmAction && (
                              <div className="p-3 rounded-xl bg-white/5 border border-white/15 space-y-2 text-xs">
                                <p className="text-white font-semibold">
                                  Confirm action: <span className="text-[#d0bcff] uppercase">{subConfirmAction.replaceAll('_', ' ')}</span>
                                </p>
                                {subConfirmAction === 'switch_to_free' && (
                                  <p className="text-red-300 text-[11px]">
                                    Warning: Switching to Free will end existing paid or admin Pro access immediately. Historical Payment records remain preserved.
                                  </p>
                                )}
                                <div className="flex gap-2">
                                  <button
                                    onClick={() => executeSubscriptionAction(subConfirmAction)}
                                    disabled={subLoading}
                                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
                                  >
                                    {subLoading ? 'Applying...' : 'Confirm'}
                                  </button>
                                  <button
                                    onClick={() => setSubConfirmAction(null)}
                                    className="px-3 py-1.5 rounded-lg bg-white/10 text-white text-xs cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* Stored Habits List */}
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <h4 className="text-xs font-bold uppercase font-geist text-[#cbc3d7]">
                            Stored Habits ({detailsModal.data.habits?.length || 0})
                          </h4>
                          <span className="text-[11px] text-[#cbc3d7]/70 font-inter">
                            Data preserved safely regardless of block status
                          </span>
                        </div>

                        {detailsModal.data.habits?.length === 0 ? (
                          <div className="p-4 bg-[#131316] rounded-2xl text-center text-xs text-[#cbc3d7]">
                            No habits created yet.
                          </div>
                        ) : (
                          <div className="space-y-2 max-h-48 overflow-y-auto">
                            {detailsModal.data.habits?.map((h) => (
                              <div
                                key={h.id}
                                className="p-3 bg-[#131316] border border-white/5 rounded-xl flex items-center justify-between text-xs"
                              >
                                <div className="flex items-center gap-2.5">
                                  <span className="text-base">{h.icon || '🎯'}</span>
                                  <div>
                                    <div className="font-bold text-white">{h.title}</div>
                                    <span className="text-[10px] text-[#cbc3d7] capitalize">
                                      {h.category} • {h.frequency}
                                    </span>
                                  </div>
                                </div>
                                <div className="text-right font-mono text-[11px]">
                                  <span className="text-emerald-400 font-bold">🔥 {h.currentStreak || 0}d streak</span>
                                  <span className="text-[#cbc3d7] block text-[10px]">
                                    {h.totalCompletions || 0} completions
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Badges List */}
                      {detailsModal.data.user?.badges?.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-bold uppercase font-geist text-[#cbc3d7]">
                            Earned Badges ({detailsModal.data.user.badges.length})
                          </h4>
                          <div className="flex flex-wrap gap-2">
                            {detailsModal.data.user.badges.map((b, i) => (
                              <span
                                key={i}
                                className="px-2.5 py-1 rounded-xl bg-white/5 border border-white/10 text-xs font-geist text-[#ffb95f] flex items-center gap-1.5"
                              >
                                <Award className="w-3.5 h-3.5" /> {b.name || b.title || b.id || b}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-center text-xs text-[#cbc3d7]">Failed to load details.</div>
                  )}
                </div>

                {/* Modal Footer Actions */}
                <div className="p-4 border-t border-white/5 bg-[#18181b] flex items-center justify-between">
                  <span className="text-[11px] text-[#cbc3d7] font-inter">
                    Moderation status is instantly applied across all platform endpoints.
                  </span>

                  {detailsModal.user?.email?.toLowerCase() !== 'sahiljadhav7414@gmail.com' && (
                    <button
                      onClick={() => {
                        const targetUser = detailsModal.data?.user || detailsModal.user;
                        requestToggleStatus(targetUser);
                      }}
                      className={`px-4 py-2 rounded-xl text-xs font-bold font-geist uppercase tracking-wider transition-all cursor-pointer ${
                        detailsModal.data?.user?.status === 'blocked'
                          ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40'
                          : 'bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/40'
                      }`}
                    >
                      {detailsModal.data?.user?.status === 'blocked' ? (
                        <span className="flex items-center gap-1.5">
                          <Unlock className="w-3.5 h-3.5" /> Unblock Account
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5">
                          <Lock className="w-3.5 h-3.5" /> Block Account
                        </span>
                      )}
                    </button>
                  )}
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Refund Request Detail & Decision Modal */}
        <AnimatePresence>
          {refundModal.isOpen && refundModal.request && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                className="bg-[#1f1f22] border border-white/10 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto"
              >
                <div className="flex items-center justify-between border-b border-white/5 pb-3">
                  <div>
                    <h3 className="text-lg font-bold font-geist text-white">Refund Request Details</h3>
                    <p className="text-xs text-[#cbc3d7]">
                      {refundModal.request.user?.name} ({refundModal.request.user?.email})
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      setRefundConfirm(null);
                      setRefundModal({ isOpen: false, request: null });
                    }}
                    className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-[#cbc3d7] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="bg-[#131316] border border-white/5 rounded-2xl p-4 space-y-2 text-xs font-inter">
                  <div>
                    <span className="text-[#cbc3d7]">Status:</span>{' '}
                    <strong className="uppercase text-[#d0bcff]">{refundModal.request.status}</strong>
                  </div>
                  <div>
                    <span className="text-[#cbc3d7]">Payment Ref:</span>{' '}
                    <span className="font-mono text-white">{refundModal.request.razorpayPaymentId || 'N/A'}</span>
                  </div>
                  <div>
                    <span className="text-[#cbc3d7]">Amount:</span>{' '}
                    <span className="text-white font-semibold">
                      {refundModal.request.amount != null
                        ? `₹${refundModal.request.amount} ${refundModal.request.currency || 'INR'}`
                        : 'N/A'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#cbc3d7]">User Reason:</span>
                    <p className="text-white mt-1 bg-white/5 p-2.5 rounded-xl">{refundModal.request.reason}</p>
                  </div>
                </div>

                {refundModal.request.decisionHistory?.length > 0 && (
                  <div className="space-y-1.5 text-xs">
                    <h4 className="text-[11px] font-bold uppercase text-[#cbc3d7]">Decision History</h4>
                    {refundModal.request.decisionHistory.map((h, idx) => (
                      <div key={idx} className="p-2.5 rounded-xl bg-[#131316] border border-white/5 text-[11px] text-[#cbc3d7]">
                        <strong className="uppercase text-white">{h.status}</strong> •{' '}
                        {h.decidedAt ? new Date(h.decidedAt).toLocaleString() : ''}
                        {h.adminEmail ? ` by ${h.adminEmail}` : ''}
                        {h.note && <div className="text-white/80 mt-0.5">{h.note}</div>}
                      </div>
                    ))}
                  </div>
                )}

                {refundModal.request.status === 'pending' && (
                  <div className="space-y-3 pt-1">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-[#cbc3d7] mb-1">
                        Optional Admin Response
                      </label>
                      <textarea
                        rows={3}
                        maxLength={1000}
                        value={adminResponse}
                        onChange={(e) => setAdminResponse(e.target.value)}
                        placeholder="Add an optional note for the user email..."
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#131316] border border-white/10 text-white text-xs outline-none focus:border-[#d0bcff]"
                      />
                    </div>

                    {!refundConfirm ? (
                      <div className="flex gap-3">
                        <button
                          onClick={() => setRefundConfirm('approved')}
                          disabled={!!decidingId}
                          className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase cursor-pointer"
                        >
                          Approve Request
                        </button>
                        <button
                          onClick={() => setRefundConfirm('rejected')}
                          disabled={!!decidingId}
                          className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-xs uppercase cursor-pointer"
                        >
                          Reject Request
                        </button>
                      </div>
                    ) : (
                      <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2.5 text-xs">
                        <p className="text-white font-semibold">
                          Confirm {refundConfirm.toUpperCase()} decision?
                        </p>
                        <p className="text-[11px] text-amber-200">
                          Administrative decision only — no Razorpay refund or money transfer will occur, and an email notification will be sent to the user.
                        </p>
                        <div className="flex gap-2">
                          <button
                            onClick={() => executeRefundDecision(refundConfirm)}
                            disabled={!!decidingId}
                            className="px-4 py-2 rounded-xl bg-[#a078ff] text-[#340080] font-bold text-xs cursor-pointer disabled:opacity-50"
                          >
                            {decidingId ? 'Submitting...' : `Confirm ${refundConfirm}`}
                          </button>
                          <button
                            onClick={() => setRefundConfirm(null)}
                            disabled={!!decidingId}
                            className="px-4 py-2 rounded-xl bg-white/10 text-white text-xs cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </div>
    </AppLayout>
  );
}
