import test from 'node:test';
import assert from 'node:assert/strict';

import { loginUser, getMe } from '../controllers/authController.js';
import { getUserProfile, cancelPremium } from '../controllers/userController.js';
import {
  getAdminOverview,
  getAllUsersAdmin,
  getUserDetailsAdmin,
  createAdminHandlers,
} from '../controllers/adminController.js';
import { protectPremium } from '../middleware/premiumMiddleware.js';
import { checkAndUpdateUserPremiumStatus } from '../utils/subscriptionUtils.js';
import { inMemoryDB } from '../config/inMemoryStore.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
}

function resetStore() {
  inMemoryDB.users.length = 0;
  inMemoryDB.habits = [];
  inMemoryDB.habitLogs = [];
  inMemoryDB.xpTransactions = [];
  inMemoryDB.payments = [];
  inMemoryDB.notifications = [];
  inMemoryDB.refundRequests = [];
  inMemoryDB.adminAuditLogs = [];
}

function makeUser(id, email, overrides = {}) {
  return {
    _id: id,
    id,
    name: `User ${id}`,
    email,
    password: 'password123',
    role: 'user',
    status: 'active',
    xp: 100,
    level: 2,
    badges: [],
    isPremium: false,
    premiumSource: null,
    premiumSince: null,
    premiumExpiresAt: null,
    isCancelled: false,
    cancelledAt: null,
    expiredNotified: false,
    adminGrantedAt: null,
    adminGrantedBy: null,
    adminGrantReason: null,
    timezone: 'UTC',
    theme: 'dark',
    ...overrides,
  };
}

async function assertConsistentSurface(user, adminHandlers, { expectActive, expectCancelled = false, expectSource = null }) {
  // 1. Login
  const loginRes = createMockRes();
  await loginUser({ body: { email: user.email, password: 'password123' } }, loginRes);
  assert.equal(loginRes.statusCode, 200);
  assert.equal(loginRes.body.user.isPremium, expectActive);
  assert.equal(loginRes.body.user.isCancelled, expectCancelled);
  assert.equal(loginRes.body.user.premiumSource, expectSource);

  // 2. /auth/me
  const meRes = createMockRes();
  await getMe({ user }, meRes);
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.body.user.isPremium, expectActive);
  assert.equal(meRes.body.user.isCancelled, expectCancelled);
  assert.equal(meRes.body.user.premiumSource, expectSource);

  // 3. /users/profile
  const profRes = createMockRes();
  await getUserProfile({ user }, profRes);
  assert.equal(profRes.statusCode, 200);
  assert.equal(profRes.body.user.isPremium, expectActive);
  assert.equal(profRes.body.user.isCancelled, expectCancelled);
  assert.equal(profRes.body.user.premiumSource, expectSource);

  // 4. protectPremium middleware
  const premRes = createMockRes();
  let nextCalled = false;
  protectPremium({ user }, premRes, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, expectActive);
  if (!expectActive) assert.equal(premRes.statusCode, 403);

  // 5. Admin Directory & Details
  const dirRes = createMockRes();
  await getAllUsersAdmin({ query: {} }, dirRes);
  const row = dirRes.body.users.find((u) => u.id === user.id);
  assert.equal(row.isPremium, expectActive);
  assert.equal(row.isCancelled, expectCancelled);
  assert.equal(row.premiumSource, expectSource);

  const detRes = createMockRes();
  await getUserDetailsAdmin({ params: { id: user.id } }, detRes);
  assert.equal(detRes.body.user.isPremium, expectActive);
  assert.equal(detRes.body.user.isCancelled, expectCancelled);
  assert.equal(detRes.body.user.premiumSource, expectSource);
}

test('Subscription Lifecycle Matrix: all 7 authoritative business states remain consistent across endpoints', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'matrix_test_jwt_secret';
  const admin = makeUser('admin_1', 'admin@habitforge.com', { role: 'admin' });
  const adminHandlers = createAdminHandlers({ sendRefundDecision: async () => {} });
  const futureExp = new Date(Date.now() + 20 * 86400000);
  const pastExp = new Date(Date.now() - 3600000);

  // State 1: Active Razorpay Premium
  resetStore();
  const activeRzp = makeUser('u_1', 'u1@example.com', {
    isPremium: true,
    premiumSource: 'razorpay',
    premiumSince: new Date(),
    premiumExpiresAt: futureExp,
  });
  inMemoryDB.users.push(admin, activeRzp);
  await assertConsistentSurface(activeRzp, adminHandlers, {
    expectActive: true,
    expectCancelled: false,
    expectSource: 'razorpay',
  });

  // State 2: Cancelled Premium (retains access until expiry)
  const cancelRes = createMockRes();
  await cancelPremium({ user: activeRzp }, cancelRes);
  assert.equal(cancelRes.statusCode, 200);
  await assertConsistentSurface(activeRzp, adminHandlers, {
    expectActive: true,
    expectCancelled: true,
    expectSource: 'razorpay',
  });

  // State 3: Expired Premium (auto-revoked and stale fields cleared)
  activeRzp.premiumExpiresAt = pastExp;
  const ovBeforeCheck = createMockRes();
  await getAdminOverview({}, ovBeforeCheck);
  assert.equal(ovBeforeCheck.body.metrics.premiumUsers, 0);

  const expResult = await checkAndUpdateUserPremiumStatus(activeRzp);
  assert.equal(expResult.isPremium, false);
  await assertConsistentSurface(activeRzp, adminHandlers, {
    expectActive: false,
    expectCancelled: false,
    expectSource: null,
  });

  // State 4: Approved refund request revokes Razorpay, Admin, Legacy/Unknown, and Cancelled-Active Premium while preserving Payment history
  resetStore();
  const legacyCancelled = makeUser('u_leg', 'leg@example.com', {
    isPremium: true,
    premiumSource: null,
    premiumSince: new Date(),
    premiumExpiresAt: futureExp,
    isCancelled: true,
    cancelledAt: new Date(),
  });
  inMemoryDB.users.push(admin, legacyCancelled);
  inMemoryDB.payments.push({
    _id: 'pay_hist_1',
    id: 'pay_hist_1',
    userId: 'u_leg',
    razorpayPaymentId: 'pay_rzp_hist',
    amount: 99,
    status: 'paid',
  });
  inMemoryDB.refundRequests.push({
    _id: 'req_m1',
    id: 'req_m1',
    userId: 'u_leg',
    paymentId: 'pay_hist_1',
    reason: 'Refund',
    status: 'pending',
    decisionHistory: [],
    createdAt: new Date(),
  });
  const appRes = createMockRes();
  await adminHandlers.decideRefundRequestAdmin(
    { user: admin, params: { id: 'req_m1' }, body: { decision: 'approved' } },
    appRes
  );
  assert.equal(appRes.statusCode, 200);
  assert.equal(inMemoryDB.payments.length, 1);
  assert.equal(inMemoryDB.payments[0].status, 'paid');
  await assertConsistentSurface(legacyCancelled, adminHandlers, {
    expectActive: false,
    expectCancelled: false,
    expectSource: null,
  });

  // State 5: Rejected refund request leaves subscription unchanged
  resetStore();
  const keptUser = makeUser('u_kept', 'kept@example.com', {
    isPremium: true,
    premiumSource: 'razorpay',
    premiumSince: new Date(),
    premiumExpiresAt: futureExp,
  });
  inMemoryDB.users.push(admin, keptUser);
  inMemoryDB.refundRequests.push({
    _id: 'req_m2',
    id: 'req_m2',
    userId: 'u_kept',
    reason: 'Refund',
    status: 'pending',
    decisionHistory: [],
    createdAt: new Date(),
  });
  const rejRes = createMockRes();
  await adminHandlers.decideRefundRequestAdmin(
    { user: admin, params: { id: 'req_m2' }, body: { decision: 'rejected' } },
    rejRes
  );
  assert.equal(rejRes.statusCode, 200);
  await assertConsistentSurface(keptUser, adminHandlers, {
    expectActive: true,
    expectCancelled: false,
    expectSource: 'razorpay',
  });

  // State 6 & 7: Admin-granted Premium follows duration and expires automatically
  resetStore();
  const freeTarget = makeUser('u_adm', 'adm@example.com');
  inMemoryDB.users.push(admin, freeTarget);
  const grantRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_adm' }, body: { action: 'grant_premium', durationDays: 3, reason: 'QA' } },
    grantRes
  );
  assert.equal(grantRes.statusCode, 200);
  assert.equal(inMemoryDB.payments.length, 0); // No fake Payment
  await assertConsistentSurface(freeTarget, adminHandlers, {
    expectActive: true,
    expectCancelled: false,
    expectSource: 'admin',
  });

  // Simulate admin grant expiry
  freeTarget.premiumExpiresAt = pastExp;
  await checkAndUpdateUserPremiumStatus(freeTarget);
  await assertConsistentSurface(freeTarget, adminHandlers, {
    expectActive: false,
    expectCancelled: false,
    expectSource: null,
  });
});
