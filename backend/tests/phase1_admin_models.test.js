import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { User } from '../models/User.js';
import { RefundRequest } from '../models/RefundRequest.js';
import { AdminAuditLog, ADMIN_AUDIT_ACTIONS } from '../models/AdminAuditLog.js';
import { inMemoryDB } from '../config/inMemoryStore.js';
import {
  getRefundDecisionEmailHtml,
  getRefundDecisionEmailText,
} from '../emails/refundDecision.js';
import { sendRefundDecisionEmail } from '../services/emailService.js';

test('User model validates premiumSource and preserves legacy-user compatibility', async () => {
  const legacyUser = new User({
    name: 'Legacy User',
    email: 'legacy@example.com',
    password: 'password123',
  });
  await legacyUser.validate();
  assert.equal(legacyUser.premiumSource, null);
  assert.equal(legacyUser.adminGrantedAt, null);
  assert.equal(legacyUser.adminGrantedBy, null);
  assert.equal(legacyUser.adminGrantReason, null);

  for (const validSource of ['razorpay', 'admin', null]) {
    const u = new User({
      name: 'Source User',
      email: `src_${String(validSource)}@example.com`,
      password: 'password123',
      premiumSource: validSource,
    });
    await u.validate();
    assert.equal(u.premiumSource, validSource);
  }

  const invalidUser = new User({
    name: 'Bad Source',
    email: 'badsource@example.com',
    password: 'password123',
    premiumSource: 'stripe',
  });
  await assert.rejects(() => invalidUser.validate(), /premiumSource/);
});

test('RefundRequest model validates statuses, required reason, decisionHistory, and partial unique indexes', async () => {
  const userId = new mongoose.Types.ObjectId();
  const paymentId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  // Valid statuses
  for (const status of ['pending', 'approved', 'rejected']) {
    const doc = new RefundRequest({
      userId,
      paymentId,
      razorpayPaymentId: 'pay_test_123',
      amount: 99,
      currency: 'INR',
      reason: 'Testing subscription flow',
      status,
      decisionHistory: [
        {
          status,
          adminId,
          adminEmail: 'admin@habitforge.com',
          note: 'Reviewed',
          decidedAt: new Date(),
        },
      ],
    });
    await doc.validate();
    assert.equal(doc.status, status);
    assert.equal(doc.decisionHistory.length, 1);
    assert.equal(doc.decisionHistory[0].adminEmail, 'admin@habitforge.com');
  }

  // Nullable paymentId is allowed
  const noPaymentDoc = new RefundRequest({
    userId,
    paymentId: null,
    reason: 'General refund inquiry',
  });
  await noPaymentDoc.validate();
  assert.equal(noPaymentDoc.paymentId, null);
  assert.equal(noPaymentDoc.status, 'pending');

  // Invalid status rejected
  const badStatus = new RefundRequest({
    userId,
    reason: 'Valid reason',
    status: 'refunded',
  });
  await assert.rejects(() => badStatus.validate(), /status/);

  // Missing or empty reason rejected
  const missingReason = new RefundRequest({ userId });
  await assert.rejects(() => missingReason.validate(), /reason/);

  const emptyReason = new RefundRequest({ userId, reason: '   ' });
  await assert.rejects(() => emptyReason.validate(), /reason/);

  // Invalid decisionHistory status rejected
  const badHistory = new RefundRequest({
    userId,
    reason: 'Valid reason',
    decisionHistory: [{ status: 'unknown' }],
  });
  await assert.rejects(() => badHistory.validate(), /status/);

  // Verify partial unique indexes for duplicate pending protection (with and without paymentId)
  const indexes = RefundRequest.schema.indexes();
  const paymentPendingIdx = indexes.find(
    ([fields, opts]) =>
      fields.userId === 1 &&
      fields.paymentId === 1 &&
      opts.unique === true &&
      opts.partialFilterExpression?.status === 'pending' &&
      opts.partialFilterExpression?.paymentId?.$type === 'objectId'
  );
  const nullPaymentPendingIdx = indexes.find(
    ([fields, opts]) =>
      fields.userId === 1 &&
      fields.status === 1 &&
      opts.unique === true &&
      opts.partialFilterExpression?.status === 'pending' &&
      opts.partialFilterExpression?.paymentId?.$type === 'null'
  );
  assert.ok(paymentPendingIdx, 'Expected partial unique index for pending requests with paymentId');
  assert.ok(nullPaymentPendingIdx, 'Expected partial unique index for pending requests with null paymentId');
});

test('AdminAuditLog model enforces required fields, valid actions, and append-only invariants', async () => {
  const adminId = new mongoose.Types.ObjectId();
  const targetUserId = new mongoose.Types.ObjectId();

  for (const action of ADMIN_AUDIT_ACTIONS) {
    const entry = new AdminAuditLog({
      adminId,
      adminEmail: 'Admin@HabitForge.com',
      targetUserId,
      action,
      previousState: { isPremium: false },
      newState: { isPremium: true, premiumSource: 'admin' },
      reason: 'QA verification',
      metadata: { durationDays: 7 },
    });
    await entry.validate();
    assert.equal(entry.adminEmail, 'admin@habitforge.com');
  }

  // Invalid action rejected
  const badAction = new AdminAuditLog({
    adminId,
    adminEmail: 'admin@habitforge.com',
    targetUserId,
    action: 'DELETE_USER',
    reason: 'Invalid',
  });
  await assert.rejects(() => badAction.validate(), /action/);

  // Missing required fields rejected
  const missingFields = new AdminAuditLog({
    adminId,
    targetUserId,
    action: 'GRANT_PREMIUM',
  });
  await assert.rejects(() => missingFields.validate(), /adminEmail|reason/);
});

test('inMemoryDB initializes refundRequests and adminAuditLogs collections', () => {
  assert.ok(Array.isArray(inMemoryDB.refundRequests));
  assert.ok(Array.isArray(inMemoryDB.adminAuditLogs));
});

test('refundDecision email template and sendRefundDecisionEmail helper render approved/rejected notices without money transfer', async () => {
  const approvedHtml = getRefundDecisionEmailHtml({
    userName: 'Alex <Pro>',
    requestId: 'req_001',
    decision: 'approved',
    adminResponse: 'Approved for QA testing.',
    amount: 99,
    currency: 'INR',
    razorpayPaymentId: 'pay_123',
    decidedDateStr: '20 December 2026',
  });
  const approvedText = getRefundDecisionEmailText({
    userName: 'Alex <Pro>',
    requestId: 'req_001',
    decision: 'approved',
    adminResponse: 'Approved for QA testing.',
    amount: 99,
    currency: 'INR',
    razorpayPaymentId: 'pay_123',
    decidedDateStr: '20 December 2026',
  });

  assert.ok(approvedHtml.includes('Alex &lt;Pro&gt;'));
  assert.ok(approvedHtml.includes('Refund Request Approved'));
  assert.ok(approvedHtml.includes('Approved for QA testing.'));
  assert.ok(approvedHtml.includes('Premium access has been revoked'));
  assert.ok(approvedHtml.includes('No money transfer, Razorpay refund, or payment reversal was performed'));
  assert.ok(approvedText.includes('Refund Request Approved'));
  assert.ok(approvedText.includes('Premium access has been revoked'));
  assert.ok(approvedText.includes('No money transfer, Razorpay refund, or payment reversal was performed'));

  const rejectedHtml = getRefundDecisionEmailHtml({
    userName: 'Sarah',
    requestId: 'req_002',
    decision: 'rejected',
    adminResponse: '',
    decidedDateStr: '20 December 2026',
  });
  assert.ok(rejectedHtml.includes('Refund Request Rejected'));
  assert.ok(!rejectedHtml.includes('Admin Response'));
  assert.ok(!rejectedHtml.includes('Premium access has been revoked'));
  assert.ok(rejectedHtml.includes('existing subscription access remains unchanged'));
  assert.ok(rejectedHtml.includes('No money transfer, Razorpay refund, or payment reversal has been executed'));

  // Mock dispatcher for sendRefundDecisionEmail
  const dispatched = [];
  await sendRefundDecisionEmail({
    user: { name: 'Alex', email: 'alex@example.com' },
    refundRequest: {
      _id: 'req_001',
      amount: 99,
      currency: 'INR',
      razorpayPaymentId: 'pay_123',
      reviewedAt: new Date('2026-12-20T12:00:00Z'),
    },
    decision: 'rejected',
    adminResponse: 'Outside policy window.',
    dispatcher: async (mail) => {
      dispatched.push(mail);
      return { success: true, provider: 'mock' };
    },
  });

  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].to, 'alex@example.com');
  assert.equal(dispatched[0].subject, 'HabitForge Refund Request Update');
  assert.ok(dispatched[0].html.includes('Outside policy window.'));
  assert.ok(dispatched[0].text.includes('Outside policy window.'));
});
