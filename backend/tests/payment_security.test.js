import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  createPaymentHandlers,
  verifyHmacSha256,
} from '../controllers/paymentController.js';
import { upgradeToPremium, cancelPremium } from '../controllers/userController.js';
import { inMemoryDB } from '../config/inMemoryStore.js';

const TEST_MODE_SECRET = 'rzp_test_secret_unit_test_key_123';
const LIVE_MODE_SECRET = 'live_secret_unit_test_key_456';

function signBody(body, secret) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key, val) {
      this.headers[key] = val;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
    send(data) {
      this.body = data;
      return this;
    },
  };
}

function resetStore() {
  inMemoryDB.users.length = 0;
  inMemoryDB.payments = [];
  inMemoryDB.notifications = [];
}

function makeUser(id, email) {
  return {
    _id: id,
    id,
    name: `User ${id}`,
    email,
    xp: 0,
    level: 1,
    isPremium: false,
    isCancelled: false,
    premiumExpiresAt: null,
  };
}

test('verifyHmacSha256 validates hex signatures in constant time and fails closed', () => {
  const payload = 'order_1|pay_1';
  const sig = signBody(payload, TEST_MODE_SECRET);
  assert.equal(verifyHmacSha256(payload, sig, TEST_MODE_SECRET), true);
  assert.equal(verifyHmacSha256(payload, 'bad_sig', TEST_MODE_SECRET), false);
  assert.equal(verifyHmacSha256(payload, sig, ''), false);
  assert.equal(verifyHmacSha256(payload, '', TEST_MODE_SECRET), false);
});

test('upgradeToPremium is disabled and returns 410 without granting Premium', async () => {
  resetStore();
  const user = makeUser('u1', 'u1@example.com');
  inMemoryDB.users.push(user);

  const req = { user };
  const res = createMockRes();
  await upgradeToPremium(req, res);

  assert.equal(res.statusCode, 410);
  assert.equal(res.body?.error, 'DIRECT_UPGRADE_DISABLED');
  assert.equal(user.isPremium, false);
});

test('createOrder fails closed when Razorpay secrets are missing', async () => {
  resetStore();
  const user = makeUser('u1', 'u1@example.com');
  const handlers = createPaymentHandlers({
    getRazorpay: () => ({ razorpay: null, keyId: null, keySecret: null }),
    sendConfirmationEmail: async () => {},
  });

  const res = createMockRes();
  await handlers.createOrder({ user }, res);

  assert.equal(res.statusCode, 503);
  assert.equal(res.body?.error, 'PAYMENT_GATEWAY_UNAVAILABLE');
  assert.equal(inMemoryDB.payments.length, 0);
});

test('createOrder rejects Razorpay API failure with 502 instead of creating fake fallback order', async () => {
  resetStore();
  const user = makeUser('u1', 'u1@example.com');
  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_test_123',
      keySecret: TEST_MODE_SECRET,
      razorpay: {
        orders: {
          create: async () => {
            throw new Error('Gateway timeout');
          },
        },
      },
    }),
    sendConfirmationEmail: async () => {},
  });

  const res = createMockRes();
  await handlers.createOrder({ user }, res);

  assert.equal(res.statusCode, 502);
  assert.equal(res.body?.error, 'PAYMENT_ORDER_CREATION_FAILED');
  assert.equal(inMemoryDB.payments.length, 0);
});

for (const [label, secret] of [
  ['Test Mode', TEST_MODE_SECRET],
  ['Live Mode', LIVE_MODE_SECRET],
]) {
  test(`verifyPayment enforces valid HMAC and rejects invalid HMAC in ${label}`, async () => {
    resetStore();
    const user = makeUser('u1', 'u1@example.com');
    inMemoryDB.users.push(user);
    inMemoryDB.payments.push({
      _id: 'pay_rec_1',
      id: 'pay_rec_1',
      userId: 'u1',
      razorpayOrderId: 'order_100',
      amount: 99,
      currency: 'INR',
      status: 'created',
      plan: '30_days_premium',
      createdAt: new Date(),
    });

    const handlers = createPaymentHandlers({
      getRazorpay: () => ({
        keyId: 'rzp_key',
        keySecret: secret,
        razorpay: {
          payments: {
            fetch: async (id) => ({
              id,
              order_id: 'order_100',
              status: 'captured',
              amount: 9900,
              currency: 'INR',
              method: 'upi',
            }),
          },
        },
      }),
      sendConfirmationEmail: async () => {},
    });

    // Invalid HMAC must be rejected in BOTH Test Mode and Live Mode
    const badRes = createMockRes();
    await handlers.verifyPayment(
      {
        user,
        body: {
          razorpay_order_id: 'order_100',
          razorpay_payment_id: 'pay_bad',
          razorpay_signature: 'invalid_signature_value',
        },
      },
      badRes
    );
    assert.equal(badRes.statusCode, 400);
    assert.equal(badRes.body?.error, 'INVALID_PAYMENT_SIGNATURE');
    assert.equal(user.isPremium, false);

    // Reset order status back to created for valid signature test
    inMemoryDB.payments[0].status = 'created';
    inMemoryDB.payments[0].razorpayPaymentId = undefined;

    const validSig = signBody('order_100|pay_good', secret);
    const okRes = createMockRes();
    await handlers.verifyPayment(
      {
        user,
        body: {
          razorpay_order_id: 'order_100',
          razorpay_payment_id: 'pay_good',
          razorpay_signature: validSig,
        },
      },
      okRes
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body?.isPremium, true);
    assert.equal(user.isPremium, true);
    assert.equal(inMemoryDB.payments[0].status, 'paid');
  });
}

test('verifyPayment fails closed when keySecret is missing', async () => {
  resetStore();
  const user = makeUser('u1', 'u1@example.com');
  const handlers = createPaymentHandlers({
    getRazorpay: () => ({ razorpay: null, keyId: null, keySecret: null }),
    sendConfirmationEmail: async () => {},
  });

  const res = createMockRes();
  await handlers.verifyPayment(
    {
      user,
      body: {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'sig_1',
      },
    },
    res
  );
  assert.equal(res.statusCode, 503);
  assert.equal(user.isPremium, false);
});

test('verifyPayment rejects non-existent order and wrong-user order', async () => {
  resetStore();
  const owner = makeUser('owner', 'owner@example.com');
  const attacker = makeUser('attacker', 'attacker@example.com');
  inMemoryDB.payments.push({
    _id: 'pay_rec_1',
    id: 'pay_rec_1',
    userId: 'owner',
    razorpayOrderId: 'order_owner',
    amount: 99,
    currency: 'INR',
    status: 'created',
  });

  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: { payments: { fetch: async () => ({}) } },
    }),
    sendConfirmationEmail: async () => {},
  });

  const notFoundRes = createMockRes();
  await handlers.verifyPayment(
    {
      user: owner,
      body: {
        razorpay_order_id: 'order_missing',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: signBody('order_missing|pay_1', LIVE_MODE_SECRET),
      },
    },
    notFoundRes
  );
  assert.equal(notFoundRes.statusCode, 404);

  const wrongUserRes = createMockRes();
  await handlers.verifyPayment(
    {
      user: attacker,
      body: {
        razorpay_order_id: 'order_owner',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: signBody('order_owner|pay_1', LIVE_MODE_SECRET),
      },
    },
    wrongUserRes
  );
  assert.equal(wrongUserRes.statusCode, 403);
  assert.equal(attacker.isPremium, false);
});

test('verifyPayment prevents cross-user idempotency leak and already-paid order replay', async () => {
  resetStore();
  const owner = makeUser('owner', 'owner@example.com');
  owner.isPremium = true;
  const attacker = makeUser('attacker', 'attacker@example.com');

  inMemoryDB.payments.push({
    _id: 'pay_rec_1',
    id: 'pay_rec_1',
    userId: 'owner',
    razorpayOrderId: 'order_paid',
    razorpayPaymentId: 'pay_paid',
    amount: 99,
    currency: 'INR',
    status: 'paid',
  });

  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: { payments: { fetch: async () => ({}) } },
    }),
    sendConfirmationEmail: async () => {},
  });

  // Cross-user idempotency replay rejected with 403
  const crossUserRes = createMockRes();
  await handlers.verifyPayment(
    {
      user: attacker,
      body: {
        razorpay_order_id: 'order_paid',
        razorpay_payment_id: 'pay_paid',
        razorpay_signature: signBody('order_paid|pay_paid', LIVE_MODE_SECRET),
      },
    },
    crossUserRes
  );
  assert.equal(crossUserRes.statusCode, 403);
  assert.equal(crossUserRes.body?.payment, undefined);

  // Same user same paymentId -> idempotent 200
  const idempotentRes = createMockRes();
  await handlers.verifyPayment(
    {
      user: owner,
      body: {
        razorpay_order_id: 'order_paid',
        razorpay_payment_id: 'pay_paid',
        razorpay_signature: signBody('order_paid|pay_paid', LIVE_MODE_SECRET),
      },
    },
    idempotentRes
  );
  assert.equal(idempotentRes.statusCode, 200);

  // Same user, already-paid order with a DIFFERENT paymentId -> 409
  const replayOtherPayRes = createMockRes();
  await handlers.verifyPayment(
    {
      user: owner,
      body: {
        razorpay_order_id: 'order_paid',
        razorpay_payment_id: 'pay_different',
        razorpay_signature: signBody('order_paid|pay_different', LIVE_MODE_SECRET),
      },
    },
    replayOtherPayRes
  );
  assert.equal(replayOtherPayRes.statusCode, 409);
  assert.equal(replayOtherPayRes.body?.error, 'ORDER_ALREADY_PAID');
});

test('verifyPayment rejects amount mismatch, currency mismatch, and Razorpay fetch failures', async () => {
  resetStore();
  const user = makeUser('u1', 'u1@example.com');
  inMemoryDB.payments.push({
    _id: 'pay_rec_1',
    id: 'pay_rec_1',
    userId: 'u1',
    razorpayOrderId: 'order_1',
    amount: 99,
    currency: 'INR',
    status: 'created',
  });

  let mockPayment = {
    id: 'pay_1',
    order_id: 'order_1',
    status: 'captured',
    amount: 100, // tampered 1 INR
    currency: 'INR',
  };
  let shouldThrowFetch = false;

  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: {
        payments: {
          fetch: async () => {
            if (shouldThrowFetch) throw new Error('Razorpay unreachable');
            return mockPayment;
          },
        },
      },
    }),
    sendConfirmationEmail: async () => {},
  });

  const sig = signBody('order_1|pay_1', LIVE_MODE_SECRET);

  const amountRes = createMockRes();
  await handlers.verifyPayment(
    {
      user,
      body: {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      },
    },
    amountRes
  );
  assert.equal(amountRes.statusCode, 400);
  assert.equal(user.isPremium, false);

  mockPayment = {
    id: 'pay_1',
    order_id: 'order_1',
    status: 'captured',
    amount: 9900,
    currency: 'USD', // currency mismatch
  };
  const currencyRes = createMockRes();
  await handlers.verifyPayment(
    {
      user,
      body: {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      },
    },
    currencyRes
  );
  assert.equal(currencyRes.statusCode, 400);
  assert.equal(user.isPremium, false);

  shouldThrowFetch = true;
  const fetchErrRes = createMockRes();
  await handlers.verifyPayment(
    {
      user,
      body: {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      },
    },
    fetchErrRes
  );
  assert.equal(fetchErrRes.statusCode, 502);
  assert.equal(user.isPremium, false);
});

test('verifyPayment rejects concurrent verification attempts for the same order', async () => {
  resetStore();
  const user = makeUser('u1', 'u1@example.com');
  inMemoryDB.payments.push({
    _id: 'pay_rec_1',
    id: 'pay_rec_1',
    userId: 'u1',
    razorpayOrderId: 'order_conc',
    amount: 99,
    currency: 'INR',
    status: 'created',
  });

  let releaseFetch;
  const fetchGate = new Promise((resolve) => {
    releaseFetch = resolve;
  });

  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: {
        payments: {
          fetch: async (id) => {
            await fetchGate;
            return {
              id,
              order_id: 'order_conc',
              status: 'captured',
              amount: 9900,
              currency: 'INR',
            };
          },
        },
      },
    }),
    sendConfirmationEmail: async () => {},
  });

  const sig = signBody('order_conc|pay_conc', LIVE_MODE_SECRET);
  const req = {
    user,
    body: {
      razorpay_order_id: 'order_conc',
      razorpay_payment_id: 'pay_conc',
      razorpay_signature: sig,
    },
  };
  const res1 = createMockRes();
  const res2 = createMockRes();

  const p1 = handlers.verifyPayment(req, res1);
  const p2 = handlers.verifyPayment(req, res2);
  releaseFetch();
  await Promise.all([p1, p2]);

  assert.equal(res1.statusCode, 200);
  assert.equal(res2.statusCode, 409);
  assert.equal(res2.body?.error, 'VERIFICATION_IN_PROGRESS');
});

test('handleWebhook verifies raw-body HMAC, rejects invalid signatures & mismatched amounts, and fails closed without secret', async () => {
  resetStore();
  const user = makeUser('u1', 'u1@example.com');
  inMemoryDB.users.push(user);
  inMemoryDB.payments.push({
    _id: 'pay_rec_1',
    id: 'pay_rec_1',
    userId: 'u1',
    razorpayOrderId: 'order_wh',
    amount: 99,
    currency: 'INR',
    status: 'created',
  });

  const handlers = createPaymentHandlers({
    sendConfirmationEmail: async () => {},
  });

  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;

  try {
    // 1. Missing secret -> 503
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.RAZORPAY_KEY_SECRET;
    const noSecretRes = createMockRes();
    await handlers.handleWebhook({ headers: {}, body: {} }, noSecretRes);
    assert.equal(noSecretRes.statusCode, 503);

    // 2. Test-mode secret must still reject invalid signature
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_MODE_SECRET;
    const payloadObj = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_1',
            order_id: 'order_wh',
            status: 'captured',
            amount: 9900,
            currency: 'INR',
          },
        },
      },
    };
    // Non-canonical whitespace differs from JSON.stringify(payloadObj)
    const rawBody = Buffer.from(
      `{\n  "event": "payment.captured",\n  "payload": ${JSON.stringify(payloadObj.payload)}\n}`,
      'utf8'
    );

    const badSigRes = createMockRes();
    await handlers.handleWebhook(
      {
        headers: { 'x-razorpay-signature': 'wrong_sig' },
        body: payloadObj,
        rawBody,
      },
      badSigRes
    );
    assert.equal(badSigRes.statusCode, 400);
    assert.equal(user.isPremium, false);

    // 3. Mismatched amount rejected with 400 even with valid signature
    const badAmountObj = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_1',
            order_id: 'order_wh',
            status: 'captured',
            amount: 100,
            currency: 'INR',
          },
        },
      },
    };
    const badAmountRaw = Buffer.from(JSON.stringify(badAmountObj), 'utf8');
    const badAmountRes = createMockRes();
    await handlers.handleWebhook(
      {
        headers: {
          'x-razorpay-signature': signBody(badAmountRaw, TEST_MODE_SECRET),
        },
        body: badAmountObj,
        rawBody: badAmountRaw,
      },
      badAmountRes
    );
    assert.equal(badAmountRes.statusCode, 400);
    assert.equal(badAmountRes.body?.error, 'WEBHOOK_PAYMENT_MISMATCH');
    assert.equal(user.isPremium, false);

    // 4. Valid raw-body signature + matching amount activates Premium
    const okRes = createMockRes();
    await handlers.handleWebhook(
      {
        headers: {
          'x-razorpay-signature': signBody(rawBody, TEST_MODE_SECRET),
        },
        body: payloadObj,
        rawBody,
      },
      okRes
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(user.isPremium, true);
    assert.equal(inMemoryDB.payments[0].status, 'paid');
  } finally {
    process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
    process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
  }
});

test('getBillingHistory and submitSupportRequest enforce user ownership', async () => {
  resetStore();
  const owner = makeUser('owner', 'owner@example.com');
  const other = makeUser('other', 'other@example.com');
  inMemoryDB.payments.push({
    _id: 'pay_owner',
    id: 'pay_owner',
    userId: 'owner',
    razorpayOrderId: 'order_owner',
    amount: 99,
    currency: 'INR',
    status: 'paid',
    createdAt: new Date(),
  });

  const handlers = createPaymentHandlers({ sendConfirmationEmail: async () => {} });

  const histRes = createMockRes();
  await handlers.getBillingHistory({ user: other }, histRes);
  assert.equal(histRes.statusCode, 200);
  assert.equal(histRes.body.length, 0);

  const supportRes = createMockRes();
  await handlers.submitSupportRequest(
    { user: other, body: { paymentId: 'pay_owner', reason: 'test' } },
    supportRes
  );
  assert.equal(supportRes.statusCode, 403);
});

test('verifyPayment reconciles Premium on retry when initial user save fails', async () => {
  resetStore();
  const user = makeUser('u_rec', 'rec@example.com');
  inMemoryDB.users.push(user);
  inMemoryDB.payments.push({
    _id: 'pay_rec_retry',
    id: 'pay_rec_retry',
    userId: 'u_rec',
    razorpayOrderId: 'order_retry',
    amount: 99,
    currency: 'INR',
    status: 'created',
    createdAt: new Date(),
  });

  let shouldFailUserSave = true;
  let persistCalls = 0;

  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: {
        payments: {
          fetch: async (id) => ({
            id,
            order_id: 'order_retry',
            status: 'captured',
            amount: 9900,
            currency: 'INR',
            method: 'upi',
          }),
        },
      },
    }),
    persistUser: async () => {
      persistCalls += 1;
      if (shouldFailUserSave) {
        throw new Error('Transient DB write failure');
      }
    },
    sendConfirmationEmail: async () => {},
  });

  const sig = signBody('order_retry|pay_retry', LIVE_MODE_SECRET);

  // First attempt: payment becomes paid, user save fails -> 500 and user remains non-premium
  const firstRes = createMockRes();
  await handlers.verifyPayment(
    {
      user,
      body: {
        razorpay_order_id: 'order_retry',
        razorpay_payment_id: 'pay_retry',
        razorpay_signature: sig,
      },
    },
    firstRes
  );
  assert.equal(firstRes.statusCode, 500);
  assert.equal(inMemoryDB.payments[0].status, 'paid');
  assert.equal(user.isPremium, false);
  assert.equal(user.lastPaymentId, undefined);

  // Retry after transient failure recovers Premium without re-charging or extending
  shouldFailUserSave = false;
  const retryRes = createMockRes();
  await handlers.verifyPayment(
    {
      user,
      body: {
        razorpay_order_id: 'order_retry',
        razorpay_payment_id: 'pay_retry',
        razorpay_signature: sig,
      },
    },
    retryRes
  );
  assert.equal(retryRes.statusCode, 200);
  assert.equal(retryRes.body?.isPremium, true);
  assert.equal(user.isPremium, true);
  assert.equal(user.lastPaymentId, 'pay_retry');
  assert.equal(
    new Date(user.premiumExpiresAt).getTime(),
    new Date(inMemoryDB.payments[0].premiumExpiresAt).getTime()
  );

  // Third verification is a pure no-op and does not extend expiry or call persistUser again
  const prevExpiry = user.premiumExpiresAt;
  const thirdRes = createMockRes();
  await handlers.verifyPayment(
    {
      user,
      body: {
        razorpay_order_id: 'order_retry',
        razorpay_payment_id: 'pay_retry',
        razorpay_signature: sig,
      },
    },
    thirdRes
  );
  assert.equal(thirdRes.statusCode, 200);
  assert.equal(persistCalls, 2);
  assert.equal(user.premiumExpiresAt, prevExpiry);
});

test('duplicate webhook delivery does not extend subscription and reconciles failed initial save', async () => {
  resetStore();
  const user = makeUser('u_wh', 'wh@example.com');
  inMemoryDB.users.push(user);
  inMemoryDB.payments.push({
    _id: 'pay_wh_rec',
    id: 'pay_wh_rec',
    userId: 'u_wh',
    razorpayOrderId: 'order_wh_dup',
    amount: 99,
    currency: 'INR',
    status: 'created',
    createdAt: new Date(),
  });

  let shouldFailUserSave = true;
  let persistCalls = 0;

  const handlers = createPaymentHandlers({
    persistUser: async () => {
      persistCalls += 1;
      if (shouldFailUserSave) {
        throw new Error('DB save error');
      }
    },
    sendConfirmationEmail: async () => {},
  });

  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = LIVE_MODE_SECRET;

  try {
    const payloadObj = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_dup',
            order_id: 'order_wh_dup',
            status: 'captured',
            amount: 9900,
            currency: 'INR',
          },
        },
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const sig = signBody(rawBody, LIVE_MODE_SECRET);

    // 1. First webhook marks payment paid but user save fails -> 500
    const res1 = createMockRes();
    await handlers.handleWebhook(
      { headers: { 'x-razorpay-signature': sig }, body: payloadObj, rawBody },
      res1
    );
    assert.equal(res1.statusCode, 500);
    assert.equal(inMemoryDB.payments[0].status, 'paid');
    assert.equal(user.isPremium, false);

    // 2. Webhook retry reconciles Premium onto owner
    shouldFailUserSave = false;
    const res2 = createMockRes();
    await handlers.handleWebhook(
      { headers: { 'x-razorpay-signature': sig }, body: payloadObj, rawBody },
      res2
    );
    assert.equal(res2.statusCode, 200);
    assert.equal(user.isPremium, true);
    assert.equal(user.lastPaymentId, 'pay_wh_dup');
    const firstExpiry = user.premiumExpiresAt;

    // 3. Duplicate webhook delivery does not re-persist or extend expiry
    const res3 = createMockRes();
    await handlers.handleWebhook(
      { headers: { 'x-razorpay-signature': sig }, body: payloadObj, rawBody },
      res3
    );
    assert.equal(res3.statusCode, 200);
    assert.equal(persistCalls, 2);
    assert.equal(user.premiumExpiresAt, firstExpiry);
  } finally {
    process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
  }
});

test('wrong user cannot receive Premium via reconciliation and unverified/failed payments never activate Premium', async () => {
  resetStore();
  const owner = makeUser('owner_1', 'owner@example.com');
  const wrongUser = makeUser('wrong_1', 'wrong@example.com');
  inMemoryDB.users.push(owner, wrongUser);
  inMemoryDB.payments.push(
    {
      _id: 'pay_paid_1',
      id: 'pay_paid_1',
      userId: 'owner_1',
      razorpayOrderId: 'order_paid_1',
      razorpayPaymentId: 'pay_paid_1',
      amount: 99,
      currency: 'INR',
      status: 'paid',
      premiumStartedAt: new Date(),
      premiumExpiresAt: new Date(Date.now() + 86400000),
    },
    {
      _id: 'pay_failed_1',
      id: 'pay_failed_1',
      userId: 'wrong_1',
      razorpayOrderId: 'order_failed_1',
      razorpayPaymentId: 'pay_failed_1',
      amount: 99,
      currency: 'INR',
      status: 'failed',
    }
  );

  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: { payments: { fetch: async () => ({ status: 'failed' }) } },
    }),
    sendConfirmationEmail: async () => {},
  });

  // Wrong user trying to verify/reconcile owner's paid payment -> 403, no Premium
  const wrongRes = createMockRes();
  await handlers.verifyPayment(
    {
      user: wrongUser,
      body: {
        razorpay_order_id: 'order_paid_1',
        razorpay_payment_id: 'pay_paid_1',
        razorpay_signature: signBody('order_paid_1|pay_paid_1', LIVE_MODE_SECRET),
      },
    },
    wrongRes
  );
  assert.equal(wrongRes.statusCode, 403);
  assert.equal(wrongUser.isPremium, false);

  // Unverified / failed payment cannot activate Premium
  const failedRes = createMockRes();
  await handlers.verifyPayment(
    {
      user: wrongUser,
      body: {
        razorpay_order_id: 'order_failed_1',
        razorpay_payment_id: 'pay_failed_1',
        razorpay_signature: signBody('order_failed_1|pay_failed_1', LIVE_MODE_SECRET),
      },
    },
    failedRes
  );
  assert.equal(failedRes.statusCode, 400);
  assert.equal(wrongUser.isPremium, false);
});

test('cancellation is preserved on duplicate webhook and stale older payment webhook, while legitimate new payment reactivates', async () => {
  resetStore();
  const user = makeUser('u_cancel', 'cancel@example.com');
  inMemoryDB.users.push(user);

  const tOldStart = new Date(Date.now() - 20 * 86400000);
  const tOldExp = new Date(Date.now() + 10 * 86400000);
  const tNewStart = new Date(Date.now() - 5 * 86400000);
  const tNewExp = new Date(Date.now() + 25 * 86400000);

  inMemoryDB.payments.push(
    {
      _id: 'pay_rec_old',
      id: 'pay_rec_old',
      userId: 'u_cancel',
      razorpayOrderId: 'order_old',
      razorpayPaymentId: 'pay_old',
      amount: 99,
      currency: 'INR',
      status: 'paid',
      premiumStartedAt: tOldStart,
      premiumExpiresAt: tOldExp,
      createdAt: tOldStart,
    },
    {
      _id: 'pay_rec_new',
      id: 'pay_rec_new',
      userId: 'u_cancel',
      razorpayOrderId: 'order_new',
      razorpayPaymentId: 'pay_new',
      amount: 99,
      currency: 'INR',
      status: 'paid',
      premiumStartedAt: tNewStart,
      premiumExpiresAt: tNewExp,
      createdAt: tNewStart,
    }
  );

  // User currently holds newer subscription (pay_new), then cancels
  user.isPremium = true;
  user.premiumSince = tNewStart;
  user.premiumExpiresAt = tNewExp;
  user.lastPaymentId = 'pay_new';

  const cancelRes = createMockRes();
  await cancelPremium({ user }, cancelRes);
  assert.equal(cancelRes.statusCode, 200);
  assert.equal(user.isCancelled, true);
  assert.ok(user.cancelledAt instanceof Date);
  const savedCancelledAt = user.cancelledAt;

  let emailCount = 0;
  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: {
        payments: {
          fetch: async (id) => ({
            id,
            order_id: 'order_fresh',
            status: 'captured',
            amount: 9900,
            currency: 'INR',
            method: 'upi',
          }),
        },
      },
    }),
    sendConfirmationEmail: async () => {
      emailCount += 1;
    },
  });

  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = LIVE_MODE_SECRET;

  try {
    // 1. Duplicate webhook for current cancelled payment (pay_new) preserves cancellation
    const dupPayload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_new',
            order_id: 'order_new',
            status: 'captured',
            amount: 9900,
            currency: 'INR',
          },
        },
      },
    };
    const dupRaw = Buffer.from(JSON.stringify(dupPayload), 'utf8');
    const dupRes = createMockRes();
    await handlers.handleWebhook(
      { headers: { 'x-razorpay-signature': signBody(dupRaw, LIVE_MODE_SECRET) }, body: dupPayload, rawBody: dupRaw },
      dupRes
    );
    assert.equal(dupRes.statusCode, 200);
    assert.equal(user.isCancelled, true);
    assert.equal(user.cancelledAt, savedCancelledAt);
    assert.equal(user.premiumExpiresAt, tNewExp);

    // 2. Delayed webhook for OLDER payment (pay_old) must NOT clear cancellation or overwrite dates
    const oldPayload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_old',
            order_id: 'order_old',
            status: 'captured',
            amount: 9900,
            currency: 'INR',
          },
        },
      },
    };
    const oldRaw = Buffer.from(JSON.stringify(oldPayload), 'utf8');
    const oldRes = createMockRes();
    await handlers.handleWebhook(
      { headers: { 'x-razorpay-signature': signBody(oldRaw, LIVE_MODE_SECRET) }, body: oldPayload, rawBody: oldRaw },
      oldRes
    );
    assert.equal(oldRes.statusCode, 200);
    assert.equal(user.isCancelled, true);
    assert.equal(user.cancelledAt, savedCancelledAt);
    assert.equal(user.lastPaymentId, 'pay_new');
    assert.equal(user.premiumSince, tNewStart);
    assert.equal(user.premiumExpiresAt, tNewExp);
    assert.equal(emailCount, 0);

    // 3. Legitimate NEW payment after cancellation reactivates Premium and clears cancellation
    // Backdate cancelledAt deterministically so verifyPayment's new Date() premiumStartedAt is strictly later
    user.cancelledAt = new Date(Date.now() - 1000);
    inMemoryDB.payments.push({
      _id: 'pay_rec_fresh',
      id: 'pay_rec_fresh',
      userId: 'u_cancel',
      razorpayOrderId: 'order_fresh',
      amount: 99,
      currency: 'INR',
      status: 'created',
      createdAt: new Date(Date.now() + 1000),
    });
    const freshSig = signBody('order_fresh|pay_fresh', LIVE_MODE_SECRET);
    const freshRes = createMockRes();
    await handlers.verifyPayment(
      {
        user,
        body: {
          razorpay_order_id: 'order_fresh',
          razorpay_payment_id: 'pay_fresh',
          razorpay_signature: freshSig,
        },
      },
      freshRes
    );
    assert.equal(freshRes.statusCode, 200);
    assert.equal(user.isPremium, true);
    assert.equal(user.isCancelled, false);
    assert.equal(user.cancelledAt, null);
    assert.equal(user.lastPaymentId, 'pay_fresh');
    assert.equal(emailCount, 1);
  } finally {
    process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
  }
});

test('concurrent verifyPayment and handleWebhook for same order activate once with no duplicate email or notification', async () => {
  resetStore();
  const user = makeUser('u_race', 'race@example.com');
  inMemoryDB.users.push(user);
  inMemoryDB.payments.push({
    _id: 'pay_rec_race',
    id: 'pay_rec_race',
    userId: 'u_race',
    razorpayOrderId: 'order_race',
    amount: 99,
    currency: 'INR',
    status: 'created',
    createdAt: new Date(),
  });

  let releaseFetch;
  const fetchGate = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  let emailCount = 0;
  let persistCount = 0;

  const handlers = createPaymentHandlers({
    getRazorpay: () => ({
      keyId: 'rzp_key',
      keySecret: LIVE_MODE_SECRET,
      razorpay: {
        payments: {
          fetch: async (id) => {
            await fetchGate;
            return {
              id,
              order_id: 'order_race',
              status: 'captured',
              amount: 9900,
              currency: 'INR',
              method: 'upi',
            };
          },
        },
      },
    }),
    persistUser: async () => {
      persistCount += 1;
    },
    sendConfirmationEmail: async () => {
      emailCount += 1;
    },
  });

  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = LIVE_MODE_SECRET;

  try {
    const verifyReq = {
      user,
      body: {
        razorpay_order_id: 'order_race',
        razorpay_payment_id: 'pay_race',
        razorpay_signature: signBody('order_race|pay_race', LIVE_MODE_SECRET),
      },
    };
    const whPayload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_race',
            order_id: 'order_race',
            status: 'captured',
            amount: 9900,
            currency: 'INR',
          },
        },
      },
    };
    const whRaw = Buffer.from(JSON.stringify(whPayload), 'utf8');
    const whReq = {
      headers: { 'x-razorpay-signature': signBody(whRaw, LIVE_MODE_SECRET) },
      body: whPayload,
      rawBody: whRaw,
    };

    const verifyRes = createMockRes();
    const whRes = createMockRes();

    const pVerify = handlers.verifyPayment(verifyReq, verifyRes);
    const pWebhook = handlers.handleWebhook(whReq, whRes);
    releaseFetch();
    await Promise.all([pVerify, pWebhook]);

    assert.equal(verifyRes.statusCode, 200);
    assert.equal(whRes.statusCode, 200);
    assert.equal(user.isPremium, true);
    assert.equal(user.lastPaymentId, 'pay_race');
    assert.equal(persistCount, 1);
    assert.equal(emailCount, 1);
    assert.equal(inMemoryDB.notifications.length, 1);
    assert.equal(
      new Date(user.premiumExpiresAt).getTime(),
      new Date(inMemoryDB.payments[0].premiumExpiresAt).getTime()
    );
  } finally {
    process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
  }
});

test('handleWebhook rejects missing rawBody and ignores non-captured or missing payment statuses', async () => {
  resetStore();
  const user = makeUser('u_wh_stat', 'whstat@example.com');
  inMemoryDB.users.push(user);
  inMemoryDB.payments.push({
    _id: 'pay_wh_stat',
    id: 'pay_wh_stat',
    userId: 'u_wh_stat',
    razorpayOrderId: 'order_wh_stat',
    amount: 99,
    currency: 'INR',
    status: 'created',
    createdAt: new Date(),
  });

  const handlers = createPaymentHandlers({
    sendConfirmationEmail: async () => {},
  });

  const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_MODE_SECRET;

  try {
    // 1. Missing req.rawBody -> 400
    const missingRawRes = createMockRes();
    await handlers.handleWebhook(
      {
        headers: { 'x-razorpay-signature': 'some_sig' },
        body: { event: 'payment.captured' },
      },
      missingRawRes
    );
    assert.equal(missingRawRes.statusCode, 400);
    assert.equal(user.isPremium, false);

    // 2. Non-captured (authorized, failed) and missing status -> acknowledged (200) but NEVER activates Premium
    for (const statusVal of ['authorized', 'failed', undefined]) {
      const entity = {
        id: 'pay_wh_stat_id',
        order_id: 'order_wh_stat',
        amount: 9900,
        currency: 'INR',
      };
      if (statusVal !== undefined) {
        entity.status = statusVal;
      }

      const payloadObj = {
        event: 'payment.captured',
        payload: { payment: { entity } },
      };
      const rawBody = Buffer.from(JSON.stringify(payloadObj), 'utf8');
      const sig = signBody(rawBody, TEST_MODE_SECRET);

      const res = createMockRes();
      await handlers.handleWebhook(
        { headers: { 'x-razorpay-signature': sig }, body: payloadObj, rawBody },
        res
      );
      assert.equal(res.statusCode, 200);
      assert.equal(user.isPremium, false);
      assert.equal(inMemoryDB.payments[0].status, 'created');
    }
  } finally {
    process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
  }
});

test('getReceipt and resendReceipt enforce payment ownership, paid status, and succeed for owner', async () => {
  resetStore();
  const owner = makeUser('u_rcpt_owner', 'owner@example.com');
  const other = makeUser('u_rcpt_other', 'other@example.com');
  inMemoryDB.users.push(owner, other);
  inMemoryDB.payments.push(
    {
      _id: 'pay_paid_rcpt',
      id: 'pay_paid_rcpt',
      userId: 'u_rcpt_owner',
      razorpayOrderId: 'order_paid_rcpt',
      razorpayPaymentId: 'pay_paid_rcpt_rzp',
      receiptNumber: 'HF-2026-111222',
      amount: 99,
      currency: 'INR',
      status: 'paid',
      createdAt: new Date(),
      premiumStartedAt: new Date(),
      premiumExpiresAt: new Date(Date.now() + 30 * 86400000),
    },
    {
      _id: 'pay_unpaid_rcpt',
      id: 'pay_unpaid_rcpt',
      userId: 'u_rcpt_owner',
      razorpayOrderId: 'order_unpaid_rcpt',
      amount: 99,
      currency: 'INR',
      status: 'created',
      createdAt: new Date(),
    }
  );

  let resendCalls = [];
  const handlers = createPaymentHandlers({
    sendConfirmationEmail: async (args) => {
      resendCalls.push(args);
    },
  });

  // getReceipt: cross-user -> 403
  const receiptCrossRes = createMockRes();
  await handlers.getReceipt(
    { user: other, params: { paymentId: 'pay_paid_rcpt' } },
    receiptCrossRes
  );
  assert.equal(receiptCrossRes.statusCode, 403);

  // getReceipt: unpaid -> 400
  const receiptUnpaidRes = createMockRes();
  await handlers.getReceipt(
    { user: owner, params: { paymentId: 'pay_unpaid_rcpt' } },
    receiptUnpaidRes
  );
  assert.equal(receiptUnpaidRes.statusCode, 400);

  // getReceipt: owner + paid -> 200 PDF
  const receiptOkRes = createMockRes();
  await handlers.getReceipt(
    { user: owner, params: { paymentId: 'pay_paid_rcpt' } },
    receiptOkRes
  );
  assert.equal(receiptOkRes.statusCode, 200);
  assert.equal(receiptOkRes.headers['Content-Type'], 'application/pdf');
  assert.ok(Buffer.isBuffer(receiptOkRes.body));
  assert.equal(receiptOkRes.body.subarray(0, 5).toString('utf8'), '%PDF-');

  // resendReceipt: cross-user -> 403
  const resendCrossRes = createMockRes();
  await handlers.resendReceipt(
    { user: other, params: { paymentId: 'pay_paid_rcpt' } },
    resendCrossRes
  );
  assert.equal(resendCrossRes.statusCode, 403);

  // resendReceipt: unpaid -> 400
  const resendUnpaidRes = createMockRes();
  await handlers.resendReceipt(
    { user: owner, params: { paymentId: 'pay_unpaid_rcpt' } },
    resendUnpaidRes
  );
  assert.equal(resendUnpaidRes.statusCode, 400);

  // resendReceipt: owner + paid -> 200
  const resendOkRes = createMockRes();
  await handlers.resendReceipt(
    { user: owner, params: { paymentId: 'pay_paid_rcpt' } },
    resendOkRes
  );
  assert.equal(resendOkRes.statusCode, 200);
  assert.equal(resendCalls.length, 1);
  assert.equal(resendCalls[0].force, true);
  assert.equal(resendCalls[0].payment._id, 'pay_paid_rcpt');
});


