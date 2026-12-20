import test from 'node:test';
import assert from 'node:assert/strict';

import { protect, requireAdmin } from '../middleware/authMiddleware.js';
import { createPaymentHandlers } from '../controllers/paymentController.js';
import { createAdminHandlers } from '../controllers/adminController.js';
import { getMe } from '../controllers/authController.js';
import { getUserProfile } from '../controllers/userController.js';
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
    role: 'user',
    status: 'active',
    isPremium: false,
    premiumSource: null,
    premiumSince: null,
    premiumExpiresAt: null,
    isCancelled: false,
    cancelledAt: null,
    adminGrantedAt: null,
    adminGrantedBy: null,
    adminGrantReason: null,
    ...overrides,
  };
}

test('admin middleware rejects unauthenticated (401) and non-admin (403) requests', async () => {
  // Unauthenticated -> 401
  const noAuthRes = createMockRes();
  let nextCalled = false;
  await protect({ headers: {} }, noAuthRes, () => {
    nextCalled = true;
  });
  assert.equal(noAuthRes.statusCode, 401);
  assert.equal(nextCalled, false);

  // Non-admin -> 403
  const nonAdminRes = createMockRes();
  requireAdmin({ user: makeUser('u1', 'u1@example.com', { role: 'user' }) }, nonAdminRes, () => {
    nextCalled = true;
  });
  assert.equal(nonAdminRes.statusCode, 403);
  assert.equal(nextCalled, false);

  // Admin -> passes
  const adminRes = createMockRes();
  requireAdmin({ user: makeUser('a1', 'admin@example.com', { role: 'admin' }) }, adminRes, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
});

test('user refund requests validate input, enforce ownership, block duplicate pending (409), and isolate GET list', async () => {
  resetStore();
  const user1 = makeUser('u1', 'u1@example.com', { isPremium: true, premiumSource: 'razorpay' });
  const user2 = makeUser('u2', 'u2@example.com');
  inMemoryDB.users.push(user1, user2);
  inMemoryDB.payments.push({
    _id: 'pay_doc_1',
    id: 'pay_doc_1',
    userId: 'u1',
    razorpayOrderId: 'order_1',
    razorpayPaymentId: 'pay_rzp_1',
    amount: 99,
    currency: 'INR',
    status: 'paid',
    createdAt: new Date(),
  });

  const paymentHandlers = createPaymentHandlers({ sendConfirmationEmail: async () => {} });

  // Empty reason -> 400
  const emptyRes = createMockRes();
  await paymentHandlers.submitSupportRequest(
    { user: user1, body: { paymentId: 'pay_rzp_1', reason: '   ' } },
    emptyRes
  );
  assert.equal(emptyRes.statusCode, 400);

  // Cross-user payment -> 403
  const crossRes = createMockRes();
  await paymentHandlers.submitSupportRequest(
    { user: user2, body: { paymentId: 'pay_rzp_1', reason: 'Not my payment' } },
    crossRes
  );
  assert.equal(crossRes.statusCode, 403);

  // Valid submission -> 201, does NOT change Premium or Payment
  const okRes = createMockRes();
  await paymentHandlers.submitSupportRequest(
    { user: user1, body: { paymentId: 'pay_rzp_1', reason: 'Accidental purchase' } },
    okRes
  );
  assert.equal(okRes.statusCode, 201);
  assert.equal(okRes.body.refundRequest.status, 'pending');
  assert.equal(okRes.body.refundRequest.amount, 99);
  assert.equal(user1.isPremium, true);
  assert.equal(inMemoryDB.payments[0].status, 'paid');

  // Duplicate pending request -> 409
  const dupRes = createMockRes();
  await paymentHandlers.submitSupportRequest(
    { user: user1, body: { paymentId: 'pay_rzp_1', reason: 'Submitting again' } },
    dupRes
  );
  assert.equal(dupRes.statusCode, 409);

  // User 2 cannot view User 1's requests
  const listU2 = createMockRes();
  await paymentHandlers.getMyRefundRequests({ user: user2 }, listU2);
  assert.equal(listU2.statusCode, 200);
  assert.equal(listU2.body.refundRequests.length, 0);

  const listU1 = createMockRes();
  await paymentHandlers.getMyRefundRequests({ user: user1 }, listU1);
  assert.equal(listU1.statusCode, 200);
  assert.equal(listU1.body.refundRequests.length, 1);
});

test('admin refund approval revokes Razorpay/admin Premium, handles already-Free, preserves Payment history, and rejects concurrent double-approval', async () => {
  resetStore();
  const admin = makeUser('admin_1', 'admin@habitforge.com', { role: 'admin' });
  const futureExp = new Date(Date.now() + 20 * 86400000);
  const rzpUser = makeUser('u_ref', 'uref@example.com', {
    isPremium: true,
    premiumSource: 'razorpay',
    premiumSince: new Date(),
    premiumExpiresAt: futureExp,
    isCancelled: true,
    cancelledAt: new Date(),
  });
  const adminGrantedUser = makeUser('u_adm_pro', 'admpro@example.com', {
    isPremium: true,
    premiumSource: 'admin',
    premiumSince: new Date(),
    premiumExpiresAt: futureExp,
    adminGrantedAt: new Date(),
    adminGrantedBy: 'admin_1',
    adminGrantReason: 'QA',
  });
  const freeUser = makeUser('u_already_free', 'free2@example.com', {
    isPremium: false,
    premiumSource: null,
  });

  inMemoryDB.users.push(admin, rzpUser, adminGrantedUser, freeUser);
  inMemoryDB.payments.push({
    _id: 'pay_ref_1',
    id: 'pay_ref_1',
    userId: 'u_ref',
    razorpayPaymentId: 'pay_rzp_ref_1',
    amount: 99,
    currency: 'INR',
    status: 'paid',
  });
  inMemoryDB.refundRequests.push(
    {
      _id: 'req_1',
      id: 'req_1',
      userId: 'u_ref',
      paymentId: 'pay_ref_1',
      razorpayPaymentId: 'pay_rzp_ref_1',
      amount: 99,
      currency: 'INR',
      reason: 'Need refund',
      status: 'pending',
      decisionHistory: [{ status: 'pending', decidedAt: new Date() }],
      createdAt: new Date(),
    },
    {
      _id: 'req_2',
      id: 'req_2',
      userId: 'u_adm_pro',
      paymentId: null,
      amount: null,
      currency: 'INR',
      reason: 'Admin pro refund test',
      status: 'pending',
      decisionHistory: [{ status: 'pending', decidedAt: new Date() }],
      createdAt: new Date(),
    },
    {
      _id: 'req_3',
      id: 'req_3',
      userId: 'u_already_free',
      paymentId: null,
      amount: null,
      currency: 'INR',
      reason: 'Already free user refund',
      status: 'pending',
      decisionHistory: [{ status: 'pending', decidedAt: new Date() }],
      createdAt: new Date(),
    },
    {
      _id: 'req_4',
      id: 'req_4',
      userId: 'u_adm_pro',
      paymentId: null,
      amount: null,
      currency: 'INR',
      reason: 'Reject test',
      status: 'pending',
      decisionHistory: [{ status: 'pending', decidedAt: new Date() }],
      createdAt: new Date(),
    }
  );

  // Email failure must NOT roll back decision
  const adminHandlers = createAdminHandlers({
    sendRefundDecision: async () => {
      throw new Error('Brevo outage');
    },
  });

  // 1. Concurrent approval on req_1 (Razorpay-paid user): exactly one 200 and one 409, single audit log
  const conc1 = createMockRes();
  const conc2 = createMockRes();
  await Promise.all([
    adminHandlers.decideRefundRequestAdmin(
      {
        user: admin,
        params: { id: 'req_1' },
        body: { decision: 'approved', adminResponse: 'Approved administratively' },
      },
      conc1
    ),
    adminHandlers.decideRefundRequestAdmin(
      {
        user: admin,
        params: { id: 'req_1' },
        body: { decision: 'approved', adminResponse: 'Duplicate click' },
      },
      conc2
    ),
  ]);
  const statuses = [conc1.statusCode, conc2.statusCode].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(inMemoryDB.refundRequests[0].status, 'approved');
  assert.equal(inMemoryDB.refundRequests[0].decisionHistory.length, 2);
  assert.equal(rzpUser.isPremium, false);
  assert.equal(rzpUser.premiumSource, null);
  assert.equal(rzpUser.premiumSince, null);
  assert.equal(rzpUser.premiumExpiresAt, null);
  assert.equal(rzpUser.isCancelled, false);
  assert.equal(inMemoryDB.payments[0].status, 'paid'); // Payment history preserved
  assert.equal(inMemoryDB.adminAuditLogs.length, 1);
  assert.equal(inMemoryDB.adminAuditLogs[0].action, 'APPROVE_REFUND');
  assert.equal(inMemoryDB.adminAuditLogs[0].previousState.subscription.isPremium, true);
  assert.equal(inMemoryDB.adminAuditLogs[0].previousState.subscription.premiumSource, 'razorpay');
  assert.equal(inMemoryDB.adminAuditLogs[0].newState.subscription.isPremium, false);
  assert.equal(inMemoryDB.adminAuditLogs[0].metadata.refundRequestId, 'req_1');
  assert.equal(inMemoryDB.notifications.length, 1);

  // 2. Rejecting req_4 leaves adminGrantedUser Premium untouched
  const rejRes = createMockRes();
  await adminHandlers.decideRefundRequestAdmin(
    { user: admin, params: { id: 'req_4' }, body: { decision: 'rejected', adminResponse: 'Denied' } },
    rejRes
  );
  assert.equal(rejRes.statusCode, 200);
  assert.equal(adminGrantedUser.isPremium, true);
  assert.equal(adminGrantedUser.premiumSource, 'admin');

  // 3. Approving req_2 revokes admin-granted Premium
  const appAdmRes = createMockRes();
  await adminHandlers.decideRefundRequestAdmin(
    { user: admin, params: { id: 'req_2' }, body: { decision: 'approved' } },
    appAdmRes
  );
  assert.equal(appAdmRes.statusCode, 200);
  assert.equal(adminGrantedUser.isPremium, false);
  assert.equal(adminGrantedUser.premiumSource, null);
  assert.equal(adminGrantedUser.adminGrantedAt, null);

  // 4. Approving req_3 for already-Free user succeeds and logs Free->Free transition
  const appFreeRes = createMockRes();
  await adminHandlers.decideRefundRequestAdmin(
    { user: admin, params: { id: 'req_3' }, body: { decision: 'approved' } },
    appFreeRes
  );
  assert.equal(appFreeRes.statusCode, 200);
  assert.equal(freeUser.isPremium, false);
  assert.equal(inMemoryDB.adminAuditLogs[0].previousState.subscription.isPremium, false);
  assert.equal(inMemoryDB.adminAuditLogs[0].newState.subscription.isPremium, false);
});

test('admin subscription controls enforce paid/legacy protections, create no Payment records, and write full audit logs', async () => {
  resetStore();
  const admin = makeUser('admin_1', 'admin@habitforge.com', { role: 'admin' });
  const freeUser = makeUser('u_free', 'free@example.com');
  const paidUser = makeUser('u_paid', 'paid@example.com', {
    isPremium: true,
    premiumSource: 'razorpay',
    premiumSince: new Date(),
    premiumExpiresAt: new Date(Date.now() + 15 * 86400000),
  });
  const legacyUser = makeUser('u_legacy', 'legacy@example.com', {
    isPremium: true,
    premiumSource: null,
    premiumSince: new Date(),
    premiumExpiresAt: new Date(Date.now() + 10 * 86400000),
  });

  inMemoryDB.users.push(admin, freeUser, paidUser, legacyUser);
  inMemoryDB.payments.push({
    _id: 'pay_paid_user',
    id: 'pay_paid_user',
    userId: 'u_paid',
    razorpayPaymentId: 'pay_rzp_paid',
    amount: 99,
    status: 'paid',
  });

  const adminHandlers = createAdminHandlers();

  // Missing reason -> 400
  const noReasonRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_free' }, body: { action: 'grant_premium', durationDays: 7, reason: '  ' } },
    noReasonRes
  );
  assert.equal(noReasonRes.statusCode, 400);

  // Invalid durationDays -> 400
  const badDaysRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_free' }, body: { action: 'grant_premium', durationDays: 500, reason: 'QA' } },
    badDaysRes
  );
  assert.equal(badDaysRes.statusCode, 400);

  // Grant to free user -> 200, sets premiumSource='admin', NO Payment created
  const grantRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_free' }, body: { action: 'grant_premium', durationDays: 14, reason: 'QA testing' } },
    grantRes
  );
  assert.equal(grantRes.statusCode, 200);
  assert.equal(freeUser.isPremium, true);
  assert.equal(freeUser.premiumSource, 'admin');
  assert.equal(inMemoryDB.payments.length, 1); // unchanged

  // Grant blocked for active Razorpay-paid user -> 409
  const grantPaidRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_paid' }, body: { action: 'grant_premium', durationDays: 7, reason: 'Test' } },
    grantPaidRes
  );
  assert.equal(grantPaidRes.statusCode, 409);

  // Grant blocked for active legacy user (premiumSource: null) -> 409
  const grantLegacyRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_legacy' }, body: { action: 'grant_premium', durationDays: 7, reason: 'Test' } },
    grantLegacyRes
  );
  assert.equal(grantLegacyRes.statusCode, 409);

  // Revoke blocked for Razorpay-paid user -> 400
  const revokePaidRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_paid' }, body: { action: 'revoke_admin_premium', reason: 'Test' } },
    revokePaidRes
  );
  assert.equal(revokePaidRes.statusCode, 400);
  assert.equal(paidUser.isPremium, true);

  // Revoke succeeds for admin-granted user -> 200
  const revokeAdminRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_free' }, body: { action: 'revoke_admin_premium', reason: 'QA finished' } },
    revokeAdminRes
  );
  assert.equal(revokeAdminRes.statusCode, 200);
  assert.equal(freeUser.isPremium, false);
  assert.equal(freeUser.premiumSource, null);

  // Explicit switch_to_free works on paid user and preserves Payment history
  const switchFreeRes = createMockRes();
  await adminHandlers.updateUserSubscriptionAdmin(
    { user: admin, params: { id: 'u_paid' }, body: { action: 'switch_to_free', reason: 'Manual downgrade test' } },
    switchFreeRes
  );
  assert.equal(switchFreeRes.statusCode, 200);
  assert.equal(paidUser.isPremium, false);
  assert.equal(inMemoryDB.payments.length, 1);
  assert.equal(inMemoryDB.payments[0].status, 'paid');

  // Verify Audit Logs API
  const auditRes = createMockRes();
  await adminHandlers.getAuditLogsAdmin({ query: { targetUserId: 'u_paid', page: '1', limit: '10' } }, auditRes);
  assert.equal(auditRes.statusCode, 200);
  assert.equal(auditRes.body.logs.length, 1);
  assert.equal(auditRes.body.logs[0].action, 'SWITCH_TO_FREE');
  assert.equal(auditRes.body.logs[0].adminEmail, 'admin@habitforge.com');
  assert.equal(auditRes.body.logs[0].previousState.isPremium, true);
  assert.equal(auditRes.body.logs[0].newState.isPremium, false);
  assert.equal(auditRes.body.logs[0].reason, 'Manual downgrade test');
});

test('refund approval revokes legacy/cancelled future-expiry accounts and /me + /profile consistently report Free', async () => {
  resetStore();
  const admin = makeUser('admin_1', 'admin@habitforge.com', { role: 'admin' });
  const futureExp = new Date(Date.now() + 25 * 86400000);
  const legacyCancelledUser = makeUser('u_leg_can', 'legcan@example.com', {
    isPremium: true,
    premiumSource: null,
    premiumSince: new Date(Date.now() - 5 * 86400000),
    premiumExpiresAt: futureExp,
    isCancelled: true,
    cancelledAt: new Date(Date.now() - 86400000),
  });

  inMemoryDB.users.push(admin, legacyCancelledUser);
  inMemoryDB.refundRequests.push({
    _id: 'req_leg_1',
    id: 'req_leg_1',
    userId: 'u_leg_can',
    paymentId: null,
    amount: null,
    currency: 'INR',
    reason: 'Legacy cancelled account refund',
    status: 'pending',
    decisionHistory: [{ status: 'pending', decidedAt: new Date() }],
    createdAt: new Date(),
  });

  const adminHandlers = createAdminHandlers({ sendRefundDecision: async () => {} });
  const approveRes = createMockRes();
  await adminHandlers.decideRefundRequestAdmin(
    { user: admin, params: { id: 'req_leg_1' }, body: { decision: 'approved' } },
    approveRes
  );

  assert.equal(approveRes.statusCode, 200);
  assert.equal(legacyCancelledUser.isPremium, false);
  assert.equal(legacyCancelledUser.premiumSource, null);
  assert.equal(legacyCancelledUser.premiumSince, null);
  assert.equal(legacyCancelledUser.premiumExpiresAt, null);
  assert.equal(legacyCancelledUser.isCancelled, false);
  assert.equal(legacyCancelledUser.cancelledAt, null);

  // Verify /auth/me and /users/profile consistently report Free
  const meRes = createMockRes();
  await getMe({ user: legacyCancelledUser }, meRes);
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.body.user.isPremium, false);
  assert.equal(meRes.body.user.premiumExpiresAt, null);
  assert.equal(meRes.body.user.isCancelled, false);

  const profRes = createMockRes();
  await getUserProfile({ user: legacyCancelledUser }, profRes);
  assert.equal(profRes.statusCode, 200);
  assert.equal(profRes.body.user.isPremium, false);
  assert.equal(profRes.body.user.premiumExpiresAt, null);
  assert.equal(profRes.body.user.isCancelled, false);
});
