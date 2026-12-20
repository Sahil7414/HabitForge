import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Habit } from '../models/Habit.js';
import { HabitLog } from '../models/HabitLog.js';
import { XPTransaction } from '../models/XPTransaction.js';
import { FriendRequest } from '../models/FriendRequest.js';
import { RefundRequest } from '../models/RefundRequest.js';
import { AdminAuditLog } from '../models/AdminAuditLog.js';
import { Notification } from '../models/Notification.js';
import { sendRefundDecisionEmail } from '../services/emailService.js';
import { isMongoConnected, inMemoryDB } from '../config/inMemoryStore.js';

const MASTER_ADMIN_EMAIL = 'sahiljadhav7414@gmail.com';

// @desc    Get aggregated platform metrics for Admin Dashboard
// @route   GET /api/admin/overview
export const getAdminOverview = async (req, res) => {
  try {
    if (isMongoConnected()) {
      const [
        totalUsers,
        activeUsers,
        blockedUsers,
        premiumUsers,
        totalHabits,
        totalCompletions,
        totalXpAgg,
      ] = await Promise.all([
        User.countDocuments({}),
        User.countDocuments({ status: { $ne: 'blocked' } }),
        User.countDocuments({ status: 'blocked' }),
        User.countDocuments({
          isPremium: true,
          status: { $ne: 'blocked' },
          $or: [{ premiumExpiresAt: null }, { premiumExpiresAt: { $gt: new Date() } }],
        }),
        Habit.countDocuments({}),
        HabitLog.countDocuments({}),
        User.aggregate([{ $group: { _id: null, totalXP: { $sum: '$xp' } } }]),
      ]);

      const totalPlatformXP = totalXpAgg[0]?.totalXP || 0;

      return res.json({
        metrics: {
          totalUsers,
          activeUsers,
          blockedUsers,
          premiumUsers,
          totalHabits,
          totalCompletions,
          totalPlatformXP,
        },
        systemStatus: {
          database: 'MongoDB Atlas (Connected)',
          environment: process.env.NODE_ENV || 'development',
          masterAdmin: MASTER_ADMIN_EMAIL,
          serverUptimeSeconds: Math.floor(process.uptime()),
        },
      });
    } else {
      const users = inMemoryDB.users || [];
      const habits = inMemoryDB.habits || [];
      const logs = inMemoryDB.habitLogs || [];

      return res.json({
        metrics: {
          totalUsers: users.length,
          activeUsers: users.filter((u) => u.status !== 'blocked').length,
          blockedUsers: users.filter((u) => u.status === 'blocked').length,
          premiumUsers: users.filter(
            (u) =>
              u.isPremium &&
              u.status !== 'blocked' &&
              (!u.premiumExpiresAt || new Date(u.premiumExpiresAt) > new Date())
          ).length,
          totalHabits: habits.length,
          totalCompletions: logs.length,
          totalPlatformXP: users.reduce((sum, u) => sum + (u.xp || 0), 0),
        },
        systemStatus: {
          database: 'In-Memory DB (Fallback)',
          environment: process.env.NODE_ENV || 'development',
          masterAdmin: MASTER_ADMIN_EMAIL,
          serverUptimeSeconds: Math.floor(process.uptime()),
        },
      });
    }
  } catch (error) {
    console.error('[Admin Overview Error]', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get all registered users with search, role/status filters
// @route   GET /api/admin/users
export const getAllUsersAdmin = async (req, res) => {
  try {
    const { q, role, status } = req.query;

    if (isMongoConnected()) {
      const filter = {};

      if (q && q.trim()) {
        const queryRegex = new RegExp(q.trim(), 'i');
        filter.$or = [{ name: queryRegex }, { email: queryRegex }];
      }

      if (role && role !== 'all') {
        filter.role = role;
      }

      if (status && status !== 'all') {
        filter.status = status;
      }

      const users = await User.find(filter)
        .select('-password')
        .sort({ createdAt: -1 })
        .lean();

      // Retrieve habit counts per user
      const userIds = users.map((u) => u._id);
      const habitsAgg = await Habit.aggregate([
        { $match: { userId: { $in: userIds } } },
        { $group: { _id: '$userId', count: { $sum: 1 } } },
      ]);

      const habitsMap = {};
      habitsAgg.forEach((h) => {
        habitsMap[h._id.toString()] = h.count;
      });

      const now = new Date();
      const formattedUsers = users.map((u) => {
        const isActivePro =
          !!u.isPremium && (!u.premiumExpiresAt || new Date(u.premiumExpiresAt) > now);
        return {
          id: u._id.toString(),
          name: u.name,
          email: u.email,
          avatar: u.avatar || null,
          role: u.role || (u.email?.toLowerCase() === MASTER_ADMIN_EMAIL ? 'admin' : 'user'),
          status: u.status || 'active',
          isPremium: isActivePro,
          premiumSource: isActivePro ? u.premiumSource || null : null,
          premiumExpiresAt: isActivePro ? u.premiumExpiresAt || null : null,
          isCancelled: isActivePro ? !!u.isCancelled : false,
          level: u.level || 1,
          xp: u.xp || 0,
          badgesCount: u.badges?.length || 0,
          habitsCount: habitsMap[u._id.toString()] || 0,
          authProvider: u.authProvider || 'local',
          createdAt: u.createdAt,
        };
      });

      return res.json({ users: formattedUsers });
    } else {
      let users = inMemoryDB.users || [];

      if (q && q.trim()) {
        const query = q.trim().toLowerCase();
        users = users.filter(
          (u) =>
            u.name.toLowerCase().includes(query) ||
            u.email.toLowerCase().includes(query)
        );
      }

      if (role && role !== 'all') {
        users = users.filter((u) => u.role === role);
      }

      if (status && status !== 'all') {
        users = users.filter((u) => u.status === status);
      }

      const now = new Date();
      const formattedUsers = users.map((u) => {
        const isActivePro =
          !!u.isPremium && (!u.premiumExpiresAt || new Date(u.premiumExpiresAt) > now);
        return {
          id: (u._id || u.id).toString(),
          name: u.name,
          email: u.email,
          avatar: u.avatar || null,
          role: u.role || (u.email?.toLowerCase() === MASTER_ADMIN_EMAIL ? 'admin' : 'user'),
          status: u.status || 'active',
          isPremium: isActivePro,
          premiumSource: isActivePro ? u.premiumSource || null : null,
          premiumExpiresAt: isActivePro ? u.premiumExpiresAt || null : null,
          isCancelled: isActivePro ? !!u.isCancelled : false,
          level: u.level || 1,
          xp: u.xp || 0,
          badgesCount: u.badges?.length || 0,
          habitsCount: (inMemoryDB.habits || []).filter((h) => h.userId === (u._id || u.id).toString()).length,
          authProvider: u.authProvider || 'local',
          createdAt: u.createdAt || new Date(),
        };
      });

      return res.json({ users: formattedUsers });
    }
  } catch (error) {
    console.error('[Admin Get Users Error]', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get detailed user profile for Admin Inspection
// @route   GET /api/admin/users/:id
export const getUserDetailsAdmin = async (req, res) => {
  try {
    const targetUserId = req.params.id;

    if (isMongoConnected()) {
      const user = await User.findById(targetUserId).select('-password').lean();
      if (!user) {
        return res.status(404).json({ message: 'User not found' });
      }

      const [habits, totalCompletions, xpTransactionsCount, friendsCount] = await Promise.all([
        Habit.find({ userId: targetUserId }).sort({ createdAt: -1 }).lean(),
        HabitLog.countDocuments({ userId: targetUserId }),
        XPTransaction.countDocuments({ userId: targetUserId }),
        FriendRequest.countDocuments({
          $or: [{ senderId: targetUserId }, { receiverId: targetUserId }],
          status: 'accepted',
        }),
      ]);

      return res.json({
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          avatar: user.avatar || null,
          role: user.role || (user.email?.toLowerCase() === MASTER_ADMIN_EMAIL ? 'admin' : 'user'),
          status: user.status || 'active',
          isPremium:
            !!user.isPremium &&
            (!user.premiumExpiresAt || new Date(user.premiumExpiresAt) > new Date()),
          premiumSource:
            !!user.isPremium &&
            (!user.premiumExpiresAt || new Date(user.premiumExpiresAt) > new Date())
              ? user.premiumSource || null
              : null,
          premiumSince: user.premiumSince,
          premiumExpiresAt: user.premiumExpiresAt,
          isCancelled: !!user.isCancelled,
          cancelledAt: user.cancelledAt || null,
          adminGrantedAt: user.adminGrantedAt || null,
          adminGrantReason: user.adminGrantReason || null,
          level: user.level || 1,
          xp: user.xp || 0,
          badges: user.badges || [],
          timezone: user.timezone || 'UTC',
          theme: user.theme || 'dark',
          authProvider: user.authProvider || 'local',
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
        stats: {
          totalHabits: habits.length,
          activeHabits: habits.filter((h) => !h.isArchived && !h.isPaused).length,
          totalCompletions,
          xpTransactionsCount,
          friendsCount,
        },
        habits: habits.map((h) => ({
          id: h._id.toString(),
          title: h.title,
          category: h.category,
          frequency: h.frequency,
          icon: h.icon,
          color: h.color,
          currentStreak: h.currentStreak || 0,
          longestStreak: h.longestStreak || 0,
          totalCompletions: h.totalCompletions || 0,
          isArchived: !!h.isArchived,
          isPaused: !!h.isPaused,
          createdAt: h.createdAt,
        })),
      });
    } else {
      const user = (inMemoryDB.users || []).find((u) => (u._id || u.id).toString() === targetUserId);
      if (!user) {
        return res.status(404).json({ message: 'User not found' });
      }

      const userHabits = (inMemoryDB.habits || []).filter((h) => h.userId === targetUserId);
      const userLogs = (inMemoryDB.habitLogs || []).filter((l) => l.userId === targetUserId);
      const userFriends = (inMemoryDB.friendRequests || []).filter(
        (r) => (r.senderId === targetUserId || r.receiverId === targetUserId) && r.status === 'accepted'
      );

      return res.json({
        user: {
          id: (user._id || user.id).toString(),
          name: user.name,
          email: user.email,
          avatar: user.avatar || null,
          role: user.role || (user.email?.toLowerCase() === MASTER_ADMIN_EMAIL ? 'admin' : 'user'),
          status: user.status || 'active',
          isPremium:
            !!user.isPremium &&
            (!user.premiumExpiresAt || new Date(user.premiumExpiresAt) > new Date()),
          premiumSource:
            !!user.isPremium &&
            (!user.premiumExpiresAt || new Date(user.premiumExpiresAt) > new Date())
              ? user.premiumSource || null
              : null,
          premiumSince: user.premiumSince || null,
          premiumExpiresAt: user.premiumExpiresAt || null,
          isCancelled: !!user.isCancelled,
          cancelledAt: user.cancelledAt || null,
          adminGrantedAt: user.adminGrantedAt || null,
          adminGrantReason: user.adminGrantReason || null,
          level: user.level || 1,
          xp: user.xp || 0,
          badges: user.badges || [],
          timezone: user.timezone || 'UTC',
          theme: user.theme || 'dark',
          authProvider: user.authProvider || 'local',
          createdAt: user.createdAt || new Date(),
        },
        stats: {
          totalHabits: userHabits.length,
          activeHabits: userHabits.filter((h) => !h.isArchived).length,
          totalCompletions: userLogs.length,
          xpTransactionsCount: 0,
          friendsCount: userFriends.length,
        },
        habits: userHabits,
      });
    }
  } catch (error) {
    console.error('[Admin Get User Details Error]', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update user status (active / blocked)
// @route   PUT /api/admin/users/:id/status
export const updateUserStatusAdmin = async (req, res) => {
  try {
    const targetUserId = req.params.id;
    const { status } = req.body;

    if (!['active', 'blocked'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status. Must be "active" or "blocked"' });
    }

    if (isMongoConnected()) {
      const targetUser = await User.findById(targetUserId);
      if (!targetUser) {
        return res.status(404).json({ message: 'Target user not found' });
      }

      // Safety: Cannot block or alter the primary Master Admin
      if (targetUser.email.toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase()) {
        return res.status(403).json({ message: 'Cannot modify status of the Master Administrator' });
      }

      targetUser.status = status;
      await targetUser.save();

      return res.json({
        message: `User status updated to ${status}`,
        user: {
          id: targetUser._id.toString(),
          name: targetUser.name,
          email: targetUser.email,
          role: targetUser.role || 'user',
          status: targetUser.status,
        },
      });
    } else {
      const targetUser = inMemoryDB.users.find((u) => (u._id || u.id).toString() === targetUserId);
      if (!targetUser) {
        return res.status(404).json({ message: 'Target user not found' });
      }

      if (targetUser.email.toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase()) {
        return res.status(403).json({ message: 'Cannot modify status of the Master Administrator' });
      }

      targetUser.status = status;

      return res.json({
        message: `User status updated to ${status}`,
        user: {
          id: (targetUser._id || targetUser.id).toString(),
          name: targetUser.name,
          email: targetUser.email,
          role: targetUser.role || 'user',
          status: targetUser.status,
        },
      });
    }
  } catch (error) {
    console.error('[Admin Update User Status Error]', error);
    res.status(500).json({ message: error.message });
  }
};

function sanitizeUserSnapshot(u) {
  if (!u) return null;
  return {
    id: (u._id || u.id).toString(),
    name: u.name,
    email: u.email,
    isPremium: !!u.isPremium,
    premiumSource: u.premiumSource || null,
    premiumExpiresAt: u.premiumExpiresAt || null,
    isCancelled: !!u.isCancelled,
  };
}

function sanitizePaymentSnapshot(p) {
  if (!p) return null;
  return {
    id: (p._id || p.id).toString(),
    razorpayPaymentId: p.razorpayPaymentId || null,
    amount: p.amount ?? null,
    currency: p.currency || 'INR',
    status: p.status || null,
    createdAt: p.createdAt || null,
  };
}

function buildSubscriptionState(u) {
  return {
    isPremium: !!u.isPremium,
    premiumSource: u.premiumSource || null,
    premiumSince: u.premiumSince || null,
    premiumExpiresAt: u.premiumExpiresAt || null,
    isCancelled: !!u.isCancelled,
    cancelledAt: u.cancelledAt || null,
    adminGrantedAt: u.adminGrantedAt || null,
    adminGrantedBy: u.adminGrantedBy ? u.adminGrantedBy.toString() : null,
    adminGrantReason: u.adminGrantReason || null,
  };
}

export function createAdminHandlers({
  sendRefundDecision = sendRefundDecisionEmail,
} = {}) {
  const userSubLocks = new Map();
  const refundLocks = new Map();

  async function runWithLock(map, key, fn) {
    const prev = map.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current, () => current);
    map.set(key, tail);

    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (map.get(key) === tail) {
        map.delete(key);
      }
    }
  }

  // @desc    List all refund requests with optional status filter
  // @route   GET /api/admin/refund-requests
  const getRefundRequestsAdmin = async (req, res) => {
    try {
      const status = (req.query?.status || 'all').toString().toLowerCase();
      if (!['all', 'pending', 'approved', 'rejected'].includes(status)) {
        return res.status(400).json({
          message: 'Invalid status filter. Must be all, pending, approved, or rejected.',
        });
      }

      if (isMongoConnected()) {
        const filter = status === 'all' ? {} : { status };
        const requests = await RefundRequest.find(filter)
          .sort({ createdAt: -1 })
          .populate('userId', 'name email isPremium premiumSource premiumExpiresAt isCancelled')
          .populate('paymentId', 'razorpayPaymentId amount currency status createdAt')
          .populate('reviewedBy', 'name email')
          .lean();

        const formatted = requests.map((r) => ({
          id: r._id.toString(),
          user: sanitizeUserSnapshot(r.userId),
          payment: sanitizePaymentSnapshot(r.paymentId),
          razorpayPaymentId: r.razorpayPaymentId || null,
          amount: r.amount ?? null,
          currency: r.currency || 'INR',
          reason: r.reason,
          status: r.status,
          adminResponse: r.adminResponse || null,
          reviewedBy: r.reviewedBy
            ? {
                id: r.reviewedBy._id.toString(),
                name: r.reviewedBy.name,
                email: r.reviewedBy.email,
              }
            : null,
          reviewedAt: r.reviewedAt || null,
          decisionHistory: r.decisionHistory || [],
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));

        return res.json({ refundRequests: formatted });
      }

      const list = (inMemoryDB.refundRequests || [])
        .filter((r) => status === 'all' || r.status === status)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map((r) => {
          const u = (inMemoryDB.users || []).find(
            (usr) => (usr._id || usr.id)?.toString() === r.userId?.toString()
          );
          const p = r.paymentId
            ? (inMemoryDB.payments || []).find(
                (pay) => (pay._id || pay.id)?.toString() === r.paymentId?.toString()
              )
            : null;
          return {
            id: (r._id || r.id).toString(),
            user: sanitizeUserSnapshot(u) || { id: r.userId?.toString() },
            payment: sanitizePaymentSnapshot(p),
            razorpayPaymentId: r.razorpayPaymentId || null,
            amount: r.amount ?? null,
            currency: r.currency || 'INR',
            reason: r.reason,
            status: r.status,
            adminResponse: r.adminResponse || null,
            reviewedBy: r.reviewedBy ? { id: r.reviewedBy.toString() } : null,
            reviewedAt: r.reviewedAt || null,
            decisionHistory: r.decisionHistory || [],
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          };
        });

      return res.json({ refundRequests: list });
    } catch (error) {
      console.error('[Admin Get Refund Requests Error]', error.message);
      return res.status(500).json({ message: 'Unable to load refund requests.' });
    }
  };

  // @desc    Approve or reject a pending refund request (administrative only; no money transfer)
  // @route   PUT /api/admin/refund-requests/:id/decision
  const decideRefundRequestAdmin = async (req, res) => {
    try {
      const requestId = req.params.id;
      const { decision, adminResponse } = req.body || {};

      if (isMongoConnected() && !mongoose.Types.ObjectId.isValid(requestId)) {
        return res.status(400).json({ message: 'Invalid refund request ID format.' });
      }

      if (!['approved', 'rejected'].includes(decision)) {
        return res.status(400).json({
          message: 'Invalid decision. Must be "approved" or "rejected".',
        });
      }

      let trimmedResponse = null;
      if (adminResponse !== undefined && adminResponse !== null) {
        if (typeof adminResponse !== 'string') {
          return res.status(400).json({ message: 'adminResponse must be a string.' });
        }
        trimmedResponse = adminResponse.trim();
        if (trimmedResponse.length > 1000) {
          return res.status(400).json({
            message: 'adminResponse must be 1000 characters or fewer.',
          });
        }
        if (!trimmedResponse) trimmedResponse = null;
      }

      return await runWithLock(refundLocks, requestId.toString(), async () => {
        const adminId = (req.user._id || req.user.id).toString();
        const adminEmail = req.user.email || MASTER_ADMIN_EMAIL;
        const now = new Date();
        const auditAction = decision === 'approved' ? 'APPROVE_REFUND' : 'REJECT_REFUND';
        const auditReason =
          trimmedResponse ||
          (decision === 'approved'
            ? 'Approved refund request'
            : 'Rejected refund request');

        const REVOKED_SUBSCRIPTION_FIELDS = {
          isPremium: false,
          premiumSource: null,
          premiumSince: null,
          premiumExpiresAt: null,
          isCancelled: false,
          cancelledAt: null,
          adminGrantedAt: null,
          adminGrantedBy: null,
          adminGrantReason: null,
        };

        if (isMongoConnected()) {
          const existing = await RefundRequest.findById(requestId);
          if (!existing) {
            return res.status(404).json({ message: 'Refund request not found.' });
          }
          if (existing.status !== 'pending') {
            return res.status(409).json({
              error: 'REQUEST_ALREADY_DECIDED',
              message: `Refund request has already been ${existing.status}.`,
            });
          }

          const targetUser = await User.findById(existing.userId);
          if (!targetUser) {
            return res.status(404).json({ message: 'Target user not found.' });
          }

          const previousSubState = buildSubscriptionState(targetUser);
          const historyEntry = {
            status: decision,
            adminId: req.user._id,
            adminEmail,
            note: trimmedResponse,
            decidedAt: now,
          };

          let updated = null;
          let conflictOccurred = false;

          const applyDecisionChanges = async (session = null) => {
            const opts = session ? { session } : {};
            updated = await RefundRequest.findOneAndUpdate(
              { _id: requestId, status: 'pending' },
              {
                $set: {
                  status: decision,
                  adminResponse: trimmedResponse,
                  reviewedBy: req.user._id,
                  reviewedAt: now,
                },
                $push: { decisionHistory: historyEntry },
              },
              { new: true, ...(session ? { session } : {}) }
            );

            if (!updated) {
              conflictOccurred = true;
              return;
            }

            if (decision === 'approved') {
              Object.assign(targetUser, REVOKED_SUBSCRIPTION_FIELDS);
              await targetUser.save(opts);
            }

            const newSubState = buildSubscriptionState(targetUser);
            await AdminAuditLog.create(
              [
                {
                  adminId: req.user._id,
                  adminEmail,
                  targetUserId: updated.userId,
                  action: auditAction,
                  previousState: {
                    status: 'pending',
                    subscription: previousSubState,
                  },
                  newState: {
                    status: decision,
                    adminResponse: trimmedResponse,
                    subscription: newSubState,
                  },
                  reason: auditReason,
                  metadata: {
                    refundRequestId: updated._id.toString(),
                    razorpayPaymentId: updated.razorpayPaymentId || null,
                  },
                },
              ],
              opts
            );
          };

          let usedTransaction = false;
          try {
            const session = await mongoose.startSession();
            try {
              await session.withTransaction(async () => {
                await applyDecisionChanges(session);
              });
              usedTransaction = true;
            } finally {
              await session.endSession();
            }
          } catch (txErr) {
            const isStandaloneTxUnsupported =
              txErr?.code === 20 || /replica set|mongos/i.test(txErr?.message || '');
            if (usedTransaction || !isStandaloneTxUnsupported) {
              throw txErr;
            }

            // Standalone MongoDB fallback with compensating rollback
            updated = await RefundRequest.findOneAndUpdate(
              { _id: requestId, status: 'pending' },
              {
                $set: {
                  status: decision,
                  adminResponse: trimmedResponse,
                  reviewedBy: req.user._id,
                  reviewedAt: now,
                },
                $push: { decisionHistory: historyEntry },
              },
              { new: true }
            );

            if (!updated) {
              conflictOccurred = true;
            } else {
              try {
                if (decision === 'approved') {
                  Object.assign(targetUser, REVOKED_SUBSCRIPTION_FIELDS);
                  await targetUser.save();
                }

                const newSubState = buildSubscriptionState(targetUser);
                await AdminAuditLog.create({
                  adminId: req.user._id,
                  adminEmail,
                  targetUserId: updated.userId,
                  action: auditAction,
                  previousState: {
                    status: 'pending',
                    subscription: previousSubState,
                  },
                  newState: {
                    status: decision,
                    adminResponse: trimmedResponse,
                    subscription: newSubState,
                  },
                  reason: auditReason,
                  metadata: {
                    refundRequestId: updated._id.toString(),
                    razorpayPaymentId: updated.razorpayPaymentId || null,
                  },
                });
              } catch (fallbackErr) {
                Object.assign(targetUser, previousSubState);
                await targetUser.save().catch(() => {});
                await RefundRequest.findByIdAndUpdate(requestId, {
                  $set: {
                    status: 'pending',
                    adminResponse: existing.adminResponse || null,
                    reviewedBy: existing.reviewedBy || null,
                    reviewedAt: existing.reviewedAt || null,
                  },
                  $pop: { decisionHistory: 1 },
                }).catch(() => {});
                throw fallbackErr;
              }
            }
          }

          if (conflictOccurred || !updated) {
            return res.status(409).json({
              error: 'REQUEST_ALREADY_DECIDED',
              message: 'Refund request has already been decided.',
            });
          }

          await Notification.create({
            userId: updated.userId,
            type: 'system',
            title:
              decision === 'approved'
                ? 'Refund Request Approved'
                : 'Refund Request Update',
            message:
              decision === 'approved'
                ? 'Your administrative refund request has been approved. Premium access has been revoked and your account is now on the Free tier (no money transfer occurs).'
                : 'Your refund request has been reviewed and rejected. Your existing subscription access remains unchanged.',
          }).catch(() => {});

          if (targetUser?.email) {
            sendRefundDecision({
              user: targetUser,
              refundRequest: updated,
              decision,
              adminResponse: trimmedResponse || '',
            }).catch((emailErr) => {
              console.error('[Admin Refund Decision Email Error]', emailErr.message);
            });
          }

          return res.json({
            message:
              decision === 'approved'
                ? 'Refund request approved and Premium access revoked.'
                : 'Refund request rejected.',
            refundRequest: updated,
            user: {
              id: targetUser._id.toString(),
              name: targetUser.name,
              email: targetUser.email,
              ...buildSubscriptionState(targetUser),
            },
          });
        }

        // inMemoryDB mode
        if (!inMemoryDB.refundRequests) inMemoryDB.refundRequests = [];
        if (!inMemoryDB.adminAuditLogs) inMemoryDB.adminAuditLogs = [];
        if (!inMemoryDB.notifications) inMemoryDB.notifications = [];

        const existing = inMemoryDB.refundRequests.find(
          (r) => (r._id || r.id)?.toString() === requestId.toString()
        );
        if (!existing) {
          return res.status(404).json({ message: 'Refund request not found.' });
        }
        if (existing.status !== 'pending') {
          return res.status(409).json({
            error: 'REQUEST_ALREADY_DECIDED',
            message: `Refund request has already been ${existing.status}.`,
          });
        }

        const targetUser = (inMemoryDB.users || []).find(
          (u) => (u._id || u.id)?.toString() === existing.userId?.toString()
        );
        if (!targetUser) {
          return res.status(404).json({ message: 'Target user not found.' });
        }

        const previousSubState = buildSubscriptionState(targetUser);
        const historyEntry = {
          status: decision,
          adminId,
          adminEmail,
          note: trimmedResponse,
          decidedAt: now,
        };
        existing.status = decision;
        existing.adminResponse = trimmedResponse;
        existing.reviewedBy = adminId;
        existing.reviewedAt = now;
        existing.updatedAt = now;
        if (!Array.isArray(existing.decisionHistory)) existing.decisionHistory = [];
        existing.decisionHistory.push(historyEntry);

        if (decision === 'approved') {
          Object.assign(targetUser, REVOKED_SUBSCRIPTION_FIELDS);
        }
        const newSubState = buildSubscriptionState(targetUser);

        inMemoryDB.adminAuditLogs.unshift({
          _id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          adminId,
          adminEmail,
          targetUserId: existing.userId?.toString(),
          action: auditAction,
          previousState: {
            status: 'pending',
            subscription: previousSubState,
          },
          newState: {
            status: decision,
            adminResponse: trimmedResponse,
            subscription: newSubState,
          },
          reason: auditReason,
          metadata: {
            refundRequestId: (existing._id || existing.id).toString(),
            razorpayPaymentId: existing.razorpayPaymentId || null,
          },
          createdAt: now,
        });

        inMemoryDB.notifications.unshift({
          _id: `notif_${Date.now()}`,
          id: `notif_${Date.now()}`,
          userId: existing.userId?.toString(),
          type: 'system',
          title:
            decision === 'approved'
              ? 'Refund Request Approved'
              : 'Refund Request Update',
          message:
            decision === 'approved'
              ? 'Your administrative refund request has been approved. Premium access has been revoked and your account is now on the Free tier (no money transfer occurs).'
              : 'Your refund request has been reviewed and rejected. Your existing subscription access remains unchanged.',
          read: false,
          createdAt: now,
        });

        if (targetUser?.email) {
          Promise.resolve(
            sendRefundDecision({
              user: targetUser,
              refundRequest: existing,
              decision,
              adminResponse: trimmedResponse || '',
            })
          ).catch((emailErr) => {
            console.error('[Admin Refund Decision Email Error]', emailErr.message);
          });
        }

        return res.json({
          message:
            decision === 'approved'
              ? 'Refund request approved and Premium access revoked.'
              : 'Refund request rejected.',
          refundRequest: existing,
          user: {
            id: (targetUser._id || targetUser.id).toString(),
            name: targetUser.name,
            email: targetUser.email,
            ...newSubState,
          },
        });
      });
    } catch (error) {
      console.error('[Admin Decide Refund Request Error]', error.message);
      return res.status(500).json({ message: 'Unable to process refund decision.' });
    }
  };

  // @desc    Admin subscription management (grant_premium, revoke_admin_premium, switch_to_free)
  // @route   PUT /api/admin/users/:id/subscription
  const updateUserSubscriptionAdmin = async (req, res) => {
    try {
      const targetUserId = req.params.id;
      const { action, durationDays, reason } = req.body || {};

      if (isMongoConnected() && !mongoose.Types.ObjectId.isValid(targetUserId)) {
        return res.status(400).json({ message: 'Invalid user ID format.' });
      }

      if (!['grant_premium', 'switch_to_free', 'revoke_admin_premium'].includes(action)) {
        return res.status(400).json({
          message:
            'Invalid action. Must be grant_premium, switch_to_free, or revoke_admin_premium.',
        });
      }

      const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
      if (!trimmedReason) {
        return res.status(400).json({
          message: 'A non-empty reason is required for all subscription changes.',
        });
      }
      if (trimmedReason.length > 500) {
        return res.status(400).json({
          message: 'Reason must be 500 characters or fewer.',
        });
      }

      let parsedDays = null;
      if (action === 'grant_premium') {
        parsedDays = Number(durationDays);
        if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365) {
          return res.status(400).json({
            message: 'durationDays must be an integer between 1 and 365.',
          });
        }
      }

      return await runWithLock(userSubLocks, targetUserId.toString(), async () => {
        const adminId = (req.user._id || req.user.id).toString();
        const adminEmail = req.user.email || MASTER_ADMIN_EMAIL;
        const now = new Date();

        const computeNextState = (targetUser) => {
          const hasActiveExpiry =
            !targetUser.premiumExpiresAt ||
            new Date(targetUser.premiumExpiresAt) > now;
          const isCurrentlyActive = !!targetUser.isPremium && hasActiveExpiry;

          if (action === 'grant_premium') {
            if (isCurrentlyActive && targetUser.premiumSource !== 'admin') {
              return {
                errorStatus: 409,
                errorBody: {
                  error: 'ACTIVE_PAID_OR_LEGACY_PREMIUM',
                  message:
                    'Cannot grant admin Premium while user has active Razorpay-paid or legacy Premium.',
                },
              };
            }
            const expiresAt = new Date(now.getTime() + parsedDays * 86400000);
            return {
              auditAction: 'GRANT_PREMIUM',
              updates: {
                isPremium: true,
                premiumSource: 'admin',
                adminGrantedAt: now,
                adminGrantedBy: adminId,
                adminGrantReason: trimmedReason,
                premiumSince: now,
                premiumExpiresAt: expiresAt,
                isCancelled: false,
                cancelledAt: null,
                expiredNotified: false,
              },
              notifTitle: 'HabitForge Pro Granted',
              notifMessage: `An administrator granted you HabitForge Pro access for ${parsedDays} day(s).`,
            };
          }

          if (action === 'revoke_admin_premium') {
            if (targetUser.premiumSource !== 'admin') {
              return {
                errorStatus: 400,
                errorBody: {
                  error: 'CANNOT_REVOKE_NON_ADMIN_PREMIUM',
                  message:
                    'Only admin-granted Premium can be revoked with revoke_admin_premium.',
                },
              };
            }
            return {
              auditAction: 'REVOKE_ADMIN_PREMIUM',
              updates: {
                isPremium: false,
                premiumSource: null,
                adminGrantedAt: null,
                adminGrantedBy: null,
                adminGrantReason: null,
                premiumExpiresAt: null,
                isCancelled: false,
                cancelledAt: null,
              },
              notifTitle: 'Admin Pro Access Revoked',
              notifMessage: 'Your admin-granted HabitForge Pro access has been revoked.',
            };
          }

          // switch_to_free
          return {
            auditAction: 'SWITCH_TO_FREE',
            updates: {
              isPremium: false,
              premiumSource: null,
              adminGrantedAt: null,
              adminGrantedBy: null,
              adminGrantReason: null,
              premiumExpiresAt: null,
              isCancelled: false,
              cancelledAt: null,
            },
            notifTitle: 'Subscription Switched to Free',
            notifMessage: 'Your HabitForge subscription has been switched to the Free tier by an administrator.',
          };
        };

        if (isMongoConnected()) {
          const targetUser = await User.findById(targetUserId);
          if (!targetUser) {
            return res.status(404).json({ message: 'Target user not found.' });
          }

          const previousState = buildSubscriptionState(targetUser);
          const plan = computeNextState(targetUser);
          if (plan.errorStatus) {
            return res.status(plan.errorStatus).json(plan.errorBody);
          }

          const applyChanges = async (session = null) => {
            const opts = session ? { session } : {};
            Object.assign(targetUser, plan.updates);
            await targetUser.save(opts);

            const newState = buildSubscriptionState(targetUser);
            await AdminAuditLog.create(
              [
                {
                  adminId: req.user._id,
                  adminEmail,
                  targetUserId: targetUser._id,
                  action: plan.auditAction,
                  previousState,
                  newState,
                  reason: trimmedReason,
                  metadata: parsedDays ? { durationDays: parsedDays } : {},
                },
              ],
              opts
            );
          };

          // Use MongoDB transaction when supported (replica set), falling back to compensating rollback on standalone
          let usedTransaction = false;
          try {
            const session = await mongoose.startSession();
            try {
              await session.withTransaction(async () => {
                await applyChanges(session);
              });
              usedTransaction = true;
            } finally {
              await session.endSession();
            }
          } catch (txErr) {
            const isStandaloneTxUnsupported =
              txErr?.code === 20 || /replica set|mongos/i.test(txErr?.message || '');
            if (usedTransaction || !isStandaloneTxUnsupported) {
              throw txErr;
            }
            // Standalone MongoDB does not support multi-document transactions; apply with compensating rollback
            Object.assign(targetUser, plan.updates);
            await targetUser.save();
            const newState = buildSubscriptionState(targetUser);
            try {
              await AdminAuditLog.create({
                adminId: req.user._id,
                adminEmail,
                targetUserId: targetUser._id,
                action: plan.auditAction,
                previousState,
                newState,
                reason: trimmedReason,
                metadata: parsedDays ? { durationDays: parsedDays } : {},
              });
            } catch (auditErr) {
              Object.assign(targetUser, previousState);
              await targetUser.save().catch(() => {});
              throw auditErr;
            }
          }

          await Notification.create({
            userId: targetUser._id,
            type: 'system',
            title: plan.notifTitle,
            message: plan.notifMessage,
          }).catch(() => {});

          return res.json({
            message: `Subscription updated (${action}).`,
            user: {
              id: targetUser._id.toString(),
              name: targetUser.name,
              email: targetUser.email,
              ...buildSubscriptionState(targetUser),
            },
          });
        }

        // inMemoryDB mode
        if (!inMemoryDB.adminAuditLogs) inMemoryDB.adminAuditLogs = [];
        if (!inMemoryDB.notifications) inMemoryDB.notifications = [];

        const targetUser = (inMemoryDB.users || []).find(
          (u) => (u._id || u.id)?.toString() === targetUserId.toString()
        );
        if (!targetUser) {
          return res.status(404).json({ message: 'Target user not found.' });
        }

        const previousState = buildSubscriptionState(targetUser);
        const plan = computeNextState(targetUser);
        if (plan.errorStatus) {
          return res.status(plan.errorStatus).json(plan.errorBody);
        }

        Object.assign(targetUser, plan.updates);
        const newState = buildSubscriptionState(targetUser);

        inMemoryDB.adminAuditLogs.unshift({
          _id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          adminId,
          adminEmail,
          targetUserId: (targetUser._id || targetUser.id).toString(),
          action: plan.auditAction,
          previousState,
          newState,
          reason: trimmedReason,
          metadata: parsedDays ? { durationDays: parsedDays } : {},
          createdAt: now,
        });

        inMemoryDB.notifications.unshift({
          _id: `notif_${Date.now()}`,
          id: `notif_${Date.now()}`,
          userId: (targetUser._id || targetUser.id).toString(),
          type: 'system',
          title: plan.notifTitle,
          message: plan.notifMessage,
          read: false,
          createdAt: now,
        });

        return res.json({
          message: `Subscription updated (${action}).`,
          user: {
            id: (targetUser._id || targetUser.id).toString(),
            name: targetUser.name,
            email: targetUser.email,
            ...newState,
          },
        });
      });
    } catch (error) {
      console.error('[Admin Subscription Update Error]', error.message);
      return res.status(500).json({ message: 'Unable to update user subscription.' });
    }
  };

  // @desc    Read-only paginated admin audit logs
  // @route   GET /api/admin/audit-logs
  const getAuditLogsAdmin = async (req, res) => {
    try {
      const { targetUserId } = req.query || {};
      const page = Math.max(1, parseInt(req.query?.page || '1', 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query?.limit || '25', 10) || 25));
      const skip = (page - 1) * limit;

      if (targetUserId && isMongoConnected() && !mongoose.Types.ObjectId.isValid(targetUserId)) {
        return res.status(400).json({ message: 'Invalid targetUserId format.' });
      }

      if (isMongoConnected()) {
        const filter = targetUserId ? { targetUserId } : {};
        const [logs, total] = await Promise.all([
          AdminAuditLog.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('targetUserId', 'name email')
            .lean(),
          AdminAuditLog.countDocuments(filter),
        ]);

        return res.json({
          logs: logs.map((l) => ({
            id: l._id.toString(),
            adminId: l.adminId?.toString(),
            adminEmail: l.adminEmail,
            targetUser: l.targetUserId
              ? {
                  id: l.targetUserId._id?.toString(),
                  name: l.targetUserId.name,
                  email: l.targetUserId.email,
                }
              : { id: l.targetUserId?.toString() },
            action: l.action,
            previousState: l.previousState,
            newState: l.newState,
            reason: l.reason,
            metadata: l.metadata || {},
            createdAt: l.createdAt,
          })),
          pagination: { page, limit, total },
        });
      }

      let logs = (inMemoryDB.adminAuditLogs || []).slice();
      if (targetUserId) {
        logs = logs.filter((l) => l.targetUserId?.toString() === targetUserId.toString());
      }
      logs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      const total = logs.length;
      const paged = logs.slice(skip, skip + limit);

      return res.json({
        logs: paged,
        pagination: { page, limit, total },
      });
    } catch (error) {
      console.error('[Admin Audit Logs Error]', error.message);
      return res.status(500).json({ message: 'Unable to load audit logs.' });
    }
  };

  return {
    getRefundRequestsAdmin,
    decideRefundRequestAdmin,
    updateUserSubscriptionAdmin,
    getAuditLogsAdmin,
  };
}

const defaultAdminHandlers = createAdminHandlers();

export const getRefundRequestsAdmin = defaultAdminHandlers.getRefundRequestsAdmin;
export const decideRefundRequestAdmin = defaultAdminHandlers.decideRefundRequestAdmin;
export const updateUserSubscriptionAdmin = defaultAdminHandlers.updateUserSubscriptionAdmin;
export const getAuditLogsAdmin = defaultAdminHandlers.getAuditLogsAdmin;
