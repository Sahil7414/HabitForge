import crypto from 'crypto';
import mongoose from 'mongoose';
import Razorpay from 'razorpay';
import { format } from 'date-fns';
import { Payment } from '../models/Payment.js';
import { RefundRequest } from '../models/RefundRequest.js';
import { User } from '../models/User.js';
import { Notification } from '../models/Notification.js';
import { calculateNewExpiryDate } from '../utils/subscriptionUtils.js';
import {
  sendPremiumConfirmationEmail,
  sendCancellationRequestEmail,
} from '../services/emailService.js';
import {
  generateReceiptPdfBuffer,
  generateReceiptNumber,
} from '../services/receiptService.js';
import { isMongoConnected, inMemoryDB } from '../config/inMemoryStore.js';

function getRazorpayInstance() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    return { razorpay: null, keyId: null, keySecret: null };
  }
  return {
    razorpay: new Razorpay({ key_id: keyId, key_secret: keySecret }),
    keyId,
    keySecret,
  };
}

/**
 * Verifies an HMAC-SHA256 hex signature in constant time.
 * Always fails closed when payload, signature, or secret is missing.
 */
export function verifyHmacSha256(payload, signature, secret) {
  if (
    payload === undefined ||
    payload === null ||
    typeof signature !== 'string' ||
    !signature.trim() ||
    typeof secret !== 'string' ||
    !secret.trim()
  ) {
    return false;
  }

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const actualBuf = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

async function findPaymentByIdSafe(paymentId, userIdStr) {
  if (typeof paymentId !== 'string' || !paymentId.trim()) {
    return { errorStatus: 400, errorMessage: 'Invalid payment ID' };
  }

  if (isMongoConnected()) {
    if (!mongoose.Types.ObjectId.isValid(paymentId)) {
      return { errorStatus: 400, errorMessage: 'Invalid payment ID format' };
    }
    const payment = await Payment.findById(paymentId);
    if (!payment) {
      return { errorStatus: 404, errorMessage: 'Payment record not found' };
    }
    if (payment.userId.toString() !== userIdStr) {
      return {
        errorStatus: 403,
        errorMessage: 'Forbidden: You do not have permission to access this payment',
      };
    }
    return { payment };
  }

  const payment = (inMemoryDB.payments || []).find(
    (p) => p._id === paymentId || p.id === paymentId
  );
  if (!payment) {
    return { errorStatus: 404, errorMessage: 'Payment record not found' };
  }
  if (payment.userId?.toString() !== userIdStr) {
    return {
      errorStatus: 403,
      errorMessage: 'Forbidden: You do not have permission to access this payment',
    };
  }
  return { payment };
}

function buildVerifiedUserPayload(user, expiresAt) {
  return {
    id: user._id || user.id,
    name: user.name,
    email: user.email,
    xp: user.xp || 0,
    level: user.level || 1,
    isPremium: !!user.isPremium,
    premiumExpiresAt: expiresAt ?? user.premiumExpiresAt ?? null,
  };
}

async function defaultPersistUser(user) {
  if (isMongoConnected() && typeof user?.save === 'function') {
    await user.save();
  }
}

export function createPaymentHandlers({
  getRazorpay = getRazorpayInstance,
  sendConfirmationEmail = sendPremiumConfirmationEmail,
  persistUser = defaultPersistUser,
} = {}) {
  const inFlightOrderVerifications = new Set();
  const orderLocks = new Map();

  /**
   * Serializes payment state transitions and user reconciliation per orderId
   * across verifyPayment and handleWebhook to prevent concurrent races.
   */
  async function runWithOrderLock(orderId, fn) {
    const prev = orderLocks.get(orderId) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current, () => current);
    orderLocks.set(orderId, tail);

    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (orderLocks.get(orderId) === tail) {
        orderLocks.delete(orderId);
      }
    }
  }

  /**
   * Ensures [user] reflects Premium activation for an already-paid [payment]
   * owned by that user, without extending or re-activating if [lastPaymentId]
   * already matches, if the subscription was cancelled at/after this payment,
   * or if a newer subscription already exists on the user.
   */
  async function reconcileUserPremiumForPaidPayment({ payment, user }) {
    if (
      !payment ||
      payment.status !== 'paid' ||
      !payment.razorpayPaymentId ||
      !user
    ) {
      return false;
    }

    const paymentOwnerId = payment.userId?.toString();
    const userId = (user._id || user.id)?.toString();
    if (!paymentOwnerId || !userId || paymentOwnerId !== userId) {
      throw new Error('Payment ownership mismatch during Premium reconciliation.');
    }

    if (user.lastPaymentId === payment.razorpayPaymentId) {
      return false;
    }

    const paymentTimeMs = payment.premiumStartedAt
      ? new Date(payment.premiumStartedAt).getTime()
      : payment.createdAt
      ? new Date(payment.createdAt).getTime()
      : null;

    // Never allow a pre-cancellation or stale payment to reactivate a cancelled subscription
    if (user.isCancelled) {
      if (!user.cancelledAt || paymentTimeMs === null) {
        return false;
      }
      if (new Date(user.cancelledAt).getTime() >= paymentTimeMs) {
        return false;
      }
    }

    // Never allow an older payment to overwrite a newer subscription window
    if (user.premiumSince && paymentTimeMs !== null) {
      if (paymentTimeMs < new Date(user.premiumSince).getTime()) {
        return false;
      }
    }
    if (user.isPremium && user.premiumExpiresAt && payment.premiumExpiresAt) {
      if (
        new Date(payment.premiumExpiresAt).getTime() <
        new Date(user.premiumExpiresAt).getTime()
      ) {
        return false;
      }
    }

    const snapshot = {
      isPremium: user.isPremium,
      isCancelled: user.isCancelled,
      cancelledAt: user.cancelledAt,
      premiumSince: user.premiumSince,
      premiumExpiresAt: user.premiumExpiresAt,
      expiredNotified: user.expiredNotified,
      lastPaymentId: user.lastPaymentId,
    };

    const startedAt = payment.premiumStartedAt || new Date();
    const expiresAt = payment.premiumExpiresAt || calculateNewExpiryDate();

    user.isPremium = true;
    user.isCancelled = false;
    user.cancelledAt = null;
    user.premiumSince = startedAt;
    user.premiumExpiresAt = expiresAt;
    user.expiredNotified = false;
    user.lastPaymentId = payment.razorpayPaymentId;

    try {
      await persistUser(user);
      return true;
    } catch (err) {
      Object.assign(user, snapshot);
      throw err;
    }
  }

  // @desc    Create Razorpay Order (Backend determines actual price)
  // @route   POST /api/payments/create-order
  const createOrder = async (req, res) => {
    try {
      const userIdStr = (req.user._id || req.user.id).toString();
      const priceINR = parseInt(process.env.PREMIUM_PRICE_INR || '99', 10);
      const amountInPaise = priceINR * 100;
      const currency = 'INR';

      const { razorpay, keyId, keySecret } = getRazorpay();
      if (!razorpay || !keyId || !keySecret) {
        return res.status(503).json({
          error: 'PAYMENT_GATEWAY_UNAVAILABLE',
          message: 'Payment gateway is not configured.',
        });
      }

      const receiptId = `rcpt_${Date.now()}_${userIdStr.substring(0, 5)}`;

      let order;
      try {
        order = await razorpay.orders.create({
          amount: amountInPaise,
          currency,
          receipt: receiptId,
          notes: {
            userId: userIdStr,
            plan: '30_days_premium',
          },
        });
      } catch (rzpErr) {
        console.error('[Razorpay Order Creation Failed]', rzpErr?.message || rzpErr);
        return res.status(502).json({
          error: 'PAYMENT_ORDER_CREATION_FAILED',
          message: 'Unable to initiate payment order with payment gateway.',
        });
      }

      if (!order?.id) {
        return res.status(502).json({
          error: 'PAYMENT_ORDER_CREATION_FAILED',
          message: 'Invalid order response from payment gateway.',
        });
      }

      const initialReceiptNumber = generateReceiptNumber();

      if (isMongoConnected()) {
        await Payment.create({
          userId: req.user._id,
          razorpayOrderId: order.id,
          receiptNumber: initialReceiptNumber,
          amount: priceINR,
          currency,
          status: 'created',
          plan: '30_days_premium',
        });
      } else {
        if (!inMemoryDB.payments) inMemoryDB.payments = [];
        inMemoryDB.payments.push({
          _id: `pay_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          id: `pay_${Date.now()}`,
          userId: userIdStr,
          razorpayOrderId: order.id,
          receiptNumber: initialReceiptNumber,
          amount: priceINR,
          currency,
          status: 'created',
          plan: '30_days_premium',
          createdAt: new Date(),
        });
      }

      return res.status(201).json({
        orderId: order.id,
        amount: amountInPaise,
        currency,
        keyId,
        priceINR,
        plan: 'HabitForge Premium — 30 Days',
      });
    } catch (error) {
      console.error('[Create Order Error]', error.message);
      return res.status(500).json({
        error: 'PAYMENT_CREATION_FAILED',
        message: 'Failed to create payment order.',
      });
    }
  };

  // @desc    Verify Razorpay Payment Signature & Activate 30-Day Premium
  // @route   POST /api/payments/verify
  const verifyPayment = async (req, res) => {
    let lockKey = null;
    try {
      const {
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        payment_method,
      } = req.body || {};
      const userIdStr = (req.user._id || req.user.id).toString();

      if (
        typeof razorpay_order_id !== 'string' ||
        !razorpay_order_id.trim() ||
        typeof razorpay_payment_id !== 'string' ||
        !razorpay_payment_id.trim() ||
        typeof razorpay_signature !== 'string' ||
        !razorpay_signature.trim()
      ) {
        return res.status(400).json({
          error: 'INVALID_PAYMENT_PAYLOAD',
          message: 'Missing required payment verification details.',
        });
      }

      const orderId = razorpay_order_id.trim();
      const paymentId = razorpay_payment_id.trim();
      const signature = razorpay_signature.trim();

      const { razorpay, keySecret } = getRazorpay();
      if (!razorpay || !keySecret) {
        return res.status(503).json({
          error: 'PAYMENT_GATEWAY_UNAVAILABLE',
          message: 'Payment verification is not configured.',
        });
      }

      if (inFlightOrderVerifications.has(orderId)) {
        return res.status(409).json({
          error: 'VERIFICATION_IN_PROGRESS',
          message: 'Payment verification for this order is already in progress.',
        });
      }
      lockKey = orderId;
      inFlightOrderVerifications.add(lockKey);

      return await runWithOrderLock(orderId, async () => {
      // 1. User-scoped idempotency check by razorpayPaymentId
      if (isMongoConnected()) {
        const existingPaid = await Payment.findOne({
          razorpayPaymentId: paymentId,
          status: 'paid',
        });

        if (existingPaid) {
          if (existingPaid.userId.toString() !== userIdStr) {
            return res.status(403).json({
              error: 'PAYMENT_OWNERSHIP_MISMATCH',
              message: 'You do not have permission to access this payment.',
            });
          }
          const user = await User.findById(req.user._id);
          if (!user) return res.status(404).json({ message: 'User not found' });

          await reconcileUserPremiumForPaidPayment({
            payment: existingPaid,
            user,
          });

          return res.json({
            message: 'Payment already processed and verified.',
            payment: existingPaid,
            isPremium: !!user.isPremium,
            premiumExpiresAt: user.premiumExpiresAt,
            user: buildVerifiedUserPayload(user, user.premiumExpiresAt),
          });
        }
      } else {
        if (!inMemoryDB.payments) inMemoryDB.payments = [];
        const existingPaid = inMemoryDB.payments.find(
          (p) => p.razorpayPaymentId === paymentId && p.status === 'paid'
        );
        if (existingPaid) {
          if (existingPaid.userId?.toString() !== userIdStr) {
            return res.status(403).json({
              error: 'PAYMENT_OWNERSHIP_MISMATCH',
              message: 'You do not have permission to access this payment.',
            });
          }
          await reconcileUserPremiumForPaidPayment({
            payment: existingPaid,
            user: req.user,
          });
          return res.json({
            message: 'Payment already processed and verified.',
            payment: existingPaid,
            isPremium: !!req.user.isPremium,
            premiumExpiresAt: req.user.premiumExpiresAt || null,
            user: buildVerifiedUserPayload(req.user, req.user.premiumExpiresAt),
          });
        }
      }

      // 2. Verify local server-created order exists, belongs to user, and is not already paid
      let orderRecord;
      if (isMongoConnected()) {
        orderRecord = await Payment.findOne({ razorpayOrderId: orderId });
      } else {
        orderRecord = inMemoryDB.payments.find(
          (p) => p.razorpayOrderId === orderId
        );
      }

      if (!orderRecord) {
        return res.status(404).json({
          error: 'ORDER_NOT_FOUND',
          message: 'Payment order not found.',
        });
      }

      if (orderRecord.userId.toString() !== userIdStr) {
        return res.status(403).json({
          error: 'ORDER_OWNERSHIP_MISMATCH',
          message: 'You do not have permission to verify this order.',
        });
      }

      if (orderRecord.status === 'paid') {
        return res.status(409).json({
          error: 'ORDER_ALREADY_PAID',
          message: 'This payment order has already been completed.',
        });
      }

      // 3. Mandatory HMAC-SHA256 signature verification (Test and Live modes)
      const bodyData = `${orderId}|${paymentId}`;
      const isValidSignature = verifyHmacSha256(bodyData, signature, keySecret);

      if (!isValidSignature) {
        if (isMongoConnected()) {
          await Payment.findOneAndUpdate(
            { _id: orderRecord._id, userId: req.user._id, status: 'created' },
            { status: 'failed', razorpayPaymentId: paymentId }
          );
        } else if (orderRecord.status === 'created') {
          orderRecord.status = 'failed';
          orderRecord.razorpayPaymentId = paymentId;
        }

        return res.status(400).json({
          error: 'INVALID_PAYMENT_SIGNATURE',
          message: 'Payment verification failed due to invalid signature.',
        });
      }

      // 4. Server-side fetch & validation against Razorpay API
      let rzpPayment;
      try {
        rzpPayment = await razorpay.payments.fetch(paymentId);
      } catch (fetchErr) {
        console.error('[Razorpay Payment Fetch Failed]', fetchErr?.message || fetchErr);
        return res.status(502).json({
          error: 'PAYMENT_GATEWAY_VERIFICATION_FAILED',
          message: 'Unable to verify payment status with payment gateway.',
        });
      }

      const expectedPaise = Math.round(Number(orderRecord.amount) * 100);
      const expectedCurrency = String(orderRecord.currency || 'INR').toUpperCase();
      const actualCurrency = String(rzpPayment?.currency || '').toUpperCase();

      if (
        !rzpPayment ||
        rzpPayment.id !== paymentId ||
        rzpPayment.order_id !== orderId ||
        rzpPayment.status !== 'captured' ||
        Number(rzpPayment.amount) !== expectedPaise ||
        actualCurrency !== expectedCurrency
      ) {
        return res.status(400).json({
          error: 'PAYMENT_VALIDATION_FAILED',
          message:
            'Payment details do not match the server order or payment is not captured.',
        });
      }

      // 5. Atomically transition the existing order record to paid (never upsert)
      const now = new Date();
      const newExpiresAt = calculateNewExpiryDate();
      const receiptNum = orderRecord.receiptNumber || generateReceiptNumber();
      const resolvedMethod =
        typeof rzpPayment.method === 'string' && rzpPayment.method.trim()
          ? rzpPayment.method.trim()
          : payment_method || 'UPI / Card / Netbanking';

      let paymentRecord;
      if (isMongoConnected()) {
        paymentRecord = await Payment.findOneAndUpdate(
          {
            _id: orderRecord._id,
            userId: req.user._id,
            status: { $ne: 'paid' },
          },
          {
            $set: {
              razorpayPaymentId: paymentId,
              razorpaySignature: signature,
              receiptNumber: receiptNum,
              paymentMethod: resolvedMethod,
              status: 'paid',
              premiumStartedAt: now,
              premiumExpiresAt: newExpiresAt,
            },
          },
          { new: true }
        );

        if (!paymentRecord) {
          const alreadyPaid = await Payment.findOne({
            _id: orderRecord._id,
            userId: req.user._id,
            status: 'paid',
          });
          if (alreadyPaid && alreadyPaid.razorpayPaymentId === paymentId) {
            const existingUser = await User.findById(req.user._id);
            if (!existingUser) {
              return res.status(404).json({ message: 'User not found' });
            }
            await reconcileUserPremiumForPaidPayment({
              payment: alreadyPaid,
              user: existingUser,
            });
            return res.json({
              message: 'Payment already processed and verified.',
              payment: alreadyPaid,
              isPremium: !!existingUser.isPremium,
              premiumExpiresAt: existingUser.premiumExpiresAt,
              user: buildVerifiedUserPayload(
                existingUser,
                existingUser.premiumExpiresAt
              ),
            });
          }
          return res.status(409).json({
            error: 'ORDER_ALREADY_PAID',
            message: 'This payment order has already been completed.',
          });
        }
      } else {
        if (orderRecord.status === 'paid') {
          if (orderRecord.razorpayPaymentId === paymentId) {
            await reconcileUserPremiumForPaidPayment({
              payment: orderRecord,
              user: req.user,
            });
            return res.json({
              message: 'Payment already processed and verified.',
              payment: orderRecord,
              isPremium: !!req.user.isPremium,
              premiumExpiresAt: req.user.premiumExpiresAt || null,
              user: buildVerifiedUserPayload(req.user, req.user.premiumExpiresAt),
            });
          }
          return res.status(409).json({
            error: 'ORDER_ALREADY_PAID',
            message: 'This payment order has already been completed.',
          });
        }
        orderRecord.razorpayPaymentId = paymentId;
        orderRecord.razorpaySignature = signature;
        orderRecord.receiptNumber = receiptNum;
        orderRecord.paymentMethod = resolvedMethod;
        orderRecord.status = 'paid';
        orderRecord.premiumStartedAt = now;
        orderRecord.premiumExpiresAt = newExpiresAt;
        paymentRecord = orderRecord;
      }

      // 6. Activate Premium for user only after all payment checks succeed
      let user;
      if (isMongoConnected()) {
        user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ message: 'User not found' });
      } else {
        user = req.user;
      }

      await reconcileUserPremiumForPaidPayment({ payment: paymentRecord, user });

      // 7. Create In-App Notification
      const formattedExpiryStr = format(newExpiresAt, 'dd MMMM yyyy');
      const notifTitle = '🎉 HabitForge Premium Activated!';
      const notifMessage = `Your HabitForge Premium access is valid until ${formattedExpiryStr}. Unlimited habits and 365-day heatmaps are now unlocked!`;

      if (isMongoConnected()) {
        await Notification.create({
          userId: user._id,
          type: 'system',
          title: notifTitle,
          message: notifMessage,
        });
      } else {
        if (!inMemoryDB.notifications) inMemoryDB.notifications = [];
        inMemoryDB.notifications.unshift({
          _id: `notif_${Date.now()}`,
          id: `notif_${Date.now()}`,
          userId: userIdStr,
          type: 'system',
          title: notifTitle,
          message: notifMessage,
          read: false,
          createdAt: now,
        });
      }

      // 8. Asynchronously Send Purchase Confirmation Email with Attached PDF Receipt
      sendConfirmationEmail({ user, payment: paymentRecord }).catch((emailErr) => {
        console.error('[Email Notification Non-Blocking Error]', emailErr.message);
      });

      return res.json({
        message: 'Premium activated successfully!',
        isPremium: true,
        premiumExpiresAt: newExpiresAt,
        payment: paymentRecord,
        user: buildVerifiedUserPayload(user, newExpiresAt),
      });
      });
    } catch (error) {
      console.error('[Verify Payment Error]', error.message);
      return res.status(500).json({
        error: 'PAYMENT_VERIFICATION_FAILED',
        message: 'Payment verification failed.',
      });
    } finally {
      if (lockKey) {
        inFlightOrderVerifications.delete(lockKey);
      }
    }
  };

  // @desc    Download Authenticated PDF Receipt
  // @route   GET /api/payments/:paymentId/receipt
  const getReceipt = async (req, res) => {
    try {
      const { paymentId } = req.params;
      const userIdStr = (req.user._id || req.user.id).toString();

      const lookup = await findPaymentByIdSafe(paymentId, userIdStr);
      if (lookup.errorStatus) {
        return res.status(lookup.errorStatus).json({ message: lookup.errorMessage });
      }
      const { payment } = lookup;

      if (payment.status !== 'paid') {
        return res
          .status(400)
          .json({ message: 'Cannot generate receipt for unpaid or failed payments' });
      }

      const receiptNum = payment.receiptNumber || generateReceiptNumber();

      const pdfBuffer = await generateReceiptPdfBuffer({
        receiptNumber: receiptNum,
        userName: req.user.name || 'HabitForge User',
        userEmail: req.user.email || 'user@habitforge.com',
        planName: 'HabitForge Premium — 30 Days',
        amount: payment.amount || 99,
        currency: payment.currency || 'INR',
        paymentStatus: payment.status || 'paid',
        paymentMethod: payment.paymentMethod || 'UPI / Card Checkout',
        razorpayPaymentId: payment.razorpayPaymentId || 'N/A',
        razorpayOrderId: payment.razorpayOrderId || 'N/A',
        paymentDate: payment.createdAt || new Date(),
        premiumStartedAt: payment.premiumStartedAt || new Date(),
        premiumExpiresAt:
          payment.premiumExpiresAt ||
          new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=HabitForge-Payment-Receipt-${receiptNum}.pdf`
      );
      return res.send(pdfBuffer);
    } catch (error) {
      console.error('[Get Receipt Error]', error.message);
      return res.status(500).json({ message: 'Unable to generate receipt.' });
    }
  };

  // @desc    Resend Receipt Email to Registered User
  // @route   POST /api/payments/:paymentId/resend-receipt
  const resendReceipt = async (req, res) => {
    try {
      const { paymentId } = req.params;
      const userIdStr = (req.user._id || req.user.id).toString();

      const lookup = await findPaymentByIdSafe(paymentId, userIdStr);
      if (lookup.errorStatus) {
        return res.status(lookup.errorStatus).json({ message: lookup.errorMessage });
      }
      const { payment } = lookup;

      if (payment.status !== 'paid') {
        return res
          .status(400)
          .json({ message: 'Cannot resend receipt for unpaid transactions' });
      }

      await sendConfirmationEmail({ user: req.user, payment, force: true });

      return res.json({
        message: `Payment receipt emailed to ${req.user.email}!`,
        receiptEmailStatus: payment.receiptEmailStatus || 'sent',
      });
    } catch (error) {
      console.error('[Resend Receipt Error]', error.message);
      return res.status(500).json({ message: 'Unable to resend receipt.' });
    }
  };

  // @desc    Submit Refund / Support Request
  // @route   POST /api/payments/support-request
  const submitSupportRequest = async (req, res) => {
    try {
      const { paymentId, reason } = req.body || {};
      const userIdStr = (req.user._id || req.user.id).toString();

      const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
      if (!trimmedReason) {
        return res.status(400).json({
          error: 'INVALID_REFUND_REASON',
          message: 'Please provide a reason for your refund request.',
        });
      }
      if (trimmedReason.length > 1000) {
        return res.status(400).json({
          error: 'REFUND_REASON_TOO_LONG',
          message: 'Refund request reason must be 1000 characters or fewer.',
        });
      }

      let resolvedPayment = null;
      const rawPaymentId =
        paymentId !== undefined && paymentId !== null ? `${paymentId}`.trim() : '';

      if (rawPaymentId) {
        if (isMongoConnected()) {
          let found = null;
          if (mongoose.Types.ObjectId.isValid(rawPaymentId)) {
            found = await Payment.findById(rawPaymentId);
          } else {
            found = await Payment.findOne({ razorpayPaymentId: rawPaymentId });
          }

          if (!found) {
            return res.status(404).json({ message: 'Payment record not found' });
          }
          if (found.userId.toString() !== userIdStr) {
            return res.status(403).json({
              message: 'Forbidden: You do not have permission to access this payment',
            });
          }
          resolvedPayment = found;
        } else {
          const found = (inMemoryDB.payments || []).find(
            (p) =>
              p._id === rawPaymentId ||
              p.id === rawPaymentId ||
              p.razorpayPaymentId === rawPaymentId
          );
          if (!found) {
            return res.status(404).json({ message: 'Payment record not found' });
          }
          if (found.userId?.toString() !== userIdStr) {
            return res.status(403).json({
              message: 'Forbidden: You do not have permission to access this payment',
            });
          }
          resolvedPayment = found;
        }
      }

      const now = new Date();
      let createdRequest;

      if (isMongoConnected()) {
        const resolvedPaymentObjId = resolvedPayment ? resolvedPayment._id : null;
        const existingPending = await RefundRequest.findOne({
          userId: req.user._id,
          status: 'pending',
          paymentId: resolvedPaymentObjId,
        });
        if (existingPending) {
          return res.status(409).json({
            error: 'DUPLICATE_PENDING_REFUND_REQUEST',
            message: 'You already have a pending refund request for this payment.',
          });
        }

        try {
          createdRequest = await RefundRequest.create({
            userId: req.user._id,
            paymentId: resolvedPaymentObjId,
            razorpayPaymentId: resolvedPayment?.razorpayPaymentId || null,
            amount: resolvedPayment?.amount ?? null,
            currency: resolvedPayment?.currency || 'INR',
            reason: trimmedReason,
            status: 'pending',
            decisionHistory: [
              {
                status: 'pending',
                adminId: null,
                adminEmail: null,
                note: 'Submitted by user',
                decidedAt: now,
              },
            ],
          });
        } catch (createErr) {
          if (createErr?.code === 11000) {
            return res.status(409).json({
              error: 'DUPLICATE_PENDING_REFUND_REQUEST',
              message: 'You already have a pending refund request for this payment.',
            });
          }
          throw createErr;
        }
      } else {
        if (!inMemoryDB.refundRequests) inMemoryDB.refundRequests = [];
        const resolvedPaymentIdStr = resolvedPayment
          ? (resolvedPayment._id || resolvedPayment.id).toString()
          : null;

        const existingPending = inMemoryDB.refundRequests.find(
          (r) =>
            r.userId?.toString() === userIdStr &&
            r.status === 'pending' &&
            ((r.paymentId ? r.paymentId.toString() : null) === resolvedPaymentIdStr)
        );
        if (existingPending) {
          return res.status(409).json({
            error: 'DUPLICATE_PENDING_REFUND_REQUEST',
            message: 'You already have a pending refund request for this payment.',
          });
        }

        const reqId = `ref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        createdRequest = {
          _id: reqId,
          id: reqId,
          userId: userIdStr,
          paymentId: resolvedPaymentIdStr,
          razorpayPaymentId: resolvedPayment?.razorpayPaymentId || null,
          amount: resolvedPayment?.amount ?? null,
          currency: resolvedPayment?.currency || 'INR',
          reason: trimmedReason,
          status: 'pending',
          adminResponse: null,
          reviewedBy: null,
          reviewedAt: null,
          decisionHistory: [
            {
              status: 'pending',
              adminId: null,
              adminEmail: null,
              note: 'Submitted by user',
              decidedAt: now,
            },
          ],
          createdAt: now,
          updatedAt: now,
        };
        inMemoryDB.refundRequests.push(createdRequest);
      }

      sendCancellationRequestEmail({
        user: req.user,
        paymentId: resolvedPayment?.razorpayPaymentId || rawPaymentId || 'N/A',
        requestReason: trimmedReason,
      }).catch(() => {});

      return res.status(201).json({
        message:
          'Your membership support & refund request has been received. Our team will review it within 24 hours.',
        refundRequest: createdRequest,
      });
    } catch (error) {
      return res.status(500).json({ message: 'Unable to submit support request.' });
    }
  };

  // @desc    Get Authenticated User's Own Refund Requests
  // @route   GET /api/payments/refund-requests
  const getMyRefundRequests = async (req, res) => {
    try {
      const userIdStr = (req.user._id || req.user.id).toString();

      if (isMongoConnected()) {
        const requests = await RefundRequest.find({ userId: req.user._id })
          .sort({ createdAt: -1 })
          .lean();
        return res.json({ refundRequests: requests });
      }

      if (!inMemoryDB.refundRequests) inMemoryDB.refundRequests = [];
      const requests = inMemoryDB.refundRequests
        .filter((r) => r.userId?.toString() === userIdStr)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      return res.json({ refundRequests: requests });
    } catch (error) {
      return res.status(500).json({ message: 'Unable to load refund requests.' });
    }
  };

  // @desc    Get Authenticated User Billing & Payment History
  // @route   GET /api/payments/history
  const getBillingHistory = async (req, res) => {
    try {
      const userIdStr = (req.user._id || req.user.id).toString();

      if (isMongoConnected()) {
        const payments = await Payment.find({ userId: req.user._id }).sort({
          createdAt: -1,
        });
        return res.json(payments);
      }

      if (!inMemoryDB.payments) inMemoryDB.payments = [];
      const userPayments = inMemoryDB.payments
        .filter((p) => p.userId.toString() === userIdStr)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return res.json(userPayments);
    } catch (error) {
      return res.status(500).json({ message: 'Unable to load billing history.' });
    }
  };

  // @desc    Razorpay Webhook Endpoint (raw body HMAC-SHA256 verified)
  // @route   POST /api/payments/webhook
  const handleWebhook = async (req, res) => {
    try {
      const secret =
        process.env.RAZORPAY_WEBHOOK_SECRET || process.env.RAZORPAY_KEY_SECRET;
      if (!secret || !secret.trim()) {
        return res.status(503).json({
          error: 'WEBHOOK_SECRET_MISSING',
          message: 'Webhook verification is not configured.',
        });
      }

      const signature = req.headers['x-razorpay-signature'];
      if (typeof signature !== 'string' || !signature.trim()) {
        return res.status(400).json({ message: 'Webhook signature missing' });
      }

      const rawBody = req.rawBody;
      if (
        !rawBody ||
        (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string')
      ) {
        return res.status(400).json({ message: 'Raw webhook payload missing' });
      }

      if (!verifyHmacSha256(rawBody, signature, secret)) {
        return res.status(400).json({ message: 'Invalid webhook signature' });
      }

      const { event, payload } = req.body || {};
      if (event === 'payment.captured' && payload?.payment?.entity) {
        const paymentEntity = payload.payment.entity;
        const orderId = paymentEntity.order_id;
        const paymentId = paymentEntity.id;
        const actualPaise = Number(paymentEntity.amount);
        const actualCurrency = String(paymentEntity.currency || '').toUpperCase();

        if (!orderId || !paymentId) {
          return res.status(400).json({ message: 'Invalid webhook payment entity' });
        }

        if (paymentEntity.status !== 'captured') {
          return res.json({ status: 'ok' });
        }

        const mismatchError = await runWithOrderLock(orderId, async () => {
        if (isMongoConnected()) {
          const existingPayment = await Payment.findOne({
            razorpayOrderId: orderId,
          });
          if (existingPayment) {
            const expectedPaise = Math.round(Number(existingPayment.amount) * 100);
            const expectedCurrency = String(
              existingPayment.currency || 'INR'
            ).toUpperCase();

            if (
              actualPaise !== expectedPaise ||
              actualCurrency !== expectedCurrency
            ) {
              return {
                status: 400,
                body: {
                  error: 'WEBHOOK_PAYMENT_MISMATCH',
                  message: 'Webhook payment amount or currency mismatch.',
                },
              };
            }

            const user = await User.findById(existingPayment.userId);
            if (!user) {
              return null;
            }

            if (existingPayment.status !== 'paid') {
              const now = new Date();
              const newExpiresAt = calculateNewExpiryDate();
              const updated = await Payment.findOneAndUpdate(
                { _id: existingPayment._id, status: { $ne: 'paid' } },
                {
                  $set: {
                    status: 'paid',
                    razorpayPaymentId: paymentId,
                    receiptNumber:
                      existingPayment.receiptNumber || generateReceiptNumber(),
                    premiumStartedAt: now,
                    premiumExpiresAt: newExpiresAt,
                  },
                },
                { new: true }
              );

              if (updated) {
                await reconcileUserPremiumForPaidPayment({
                  payment: updated,
                  user,
                });
                sendConfirmationEmail({ user, payment: updated }).catch(() => {});
              }
            } else if (existingPayment.razorpayPaymentId === paymentId) {
              await reconcileUserPremiumForPaidPayment({
                payment: existingPayment,
                user,
              });
            }
          }
        } else {
          if (!inMemoryDB.payments) inMemoryDB.payments = [];
          const existingPayment = inMemoryDB.payments.find(
            (p) => p.razorpayOrderId === orderId
          );
          if (existingPayment) {
            const expectedPaise = Math.round(Number(existingPayment.amount) * 100);
            const expectedCurrency = String(
              existingPayment.currency || 'INR'
            ).toUpperCase();

            if (
              actualPaise !== expectedPaise ||
              actualCurrency !== expectedCurrency
            ) {
              return {
                status: 400,
                body: {
                  error: 'WEBHOOK_PAYMENT_MISMATCH',
                  message: 'Webhook payment amount or currency mismatch.',
                },
              };
            }

            const user = (inMemoryDB.users || []).find(
              (u) =>
                (u._id || u.id)?.toString() ===
                existingPayment.userId?.toString()
            );
            if (user) {
              if (existingPayment.status !== 'paid') {
                const now = new Date();
                const newExpiresAt = calculateNewExpiryDate();
                existingPayment.status = 'paid';
                existingPayment.razorpayPaymentId = paymentId;
                existingPayment.receiptNumber =
                  existingPayment.receiptNumber || generateReceiptNumber();
                existingPayment.premiumStartedAt = now;
                existingPayment.premiumExpiresAt = newExpiresAt;

                await reconcileUserPremiumForPaidPayment({
                  payment: existingPayment,
                  user,
                });

                sendConfirmationEmail({ user, payment: existingPayment }).catch(
                  () => {}
                );
              } else if (existingPayment.razorpayPaymentId === paymentId) {
                await reconcileUserPremiumForPaidPayment({
                  payment: existingPayment,
                  user,
                });
              }
            }
          }
        }
        return null;
        });

        if (mismatchError) {
          return res.status(mismatchError.status).json(mismatchError.body);
        }
      }

      return res.json({ status: 'ok' });
    } catch (error) {
      return res.status(500).json({ message: 'Webhook processing failed.' });
    }
  };

  return {
    createOrder,
    verifyPayment,
    getReceipt,
    resendReceipt,
    submitSupportRequest,
    getMyRefundRequests,
    getBillingHistory,
    handleWebhook,
  };
}

const defaultHandlers = createPaymentHandlers();

export const createOrder = defaultHandlers.createOrder;
export const verifyPayment = defaultHandlers.verifyPayment;
export const getReceipt = defaultHandlers.getReceipt;
export const resendReceipt = defaultHandlers.resendReceipt;
export const submitSupportRequest = defaultHandlers.submitSupportRequest;
export const getMyRefundRequests = defaultHandlers.getMyRefundRequests;
export const getBillingHistory = defaultHandlers.getBillingHistory;
export const handleWebhook = defaultHandlers.handleWebhook;
