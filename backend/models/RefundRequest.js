import mongoose from 'mongoose';

const decisionHistoryEntrySchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      required: true,
    },
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    adminEmail: {
      type: String,
      trim: true,
      lowercase: true,
      default: null,
    },
    note: {
      type: String,
      trim: true,
      default: null,
    },
    decidedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const refundRequestSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    paymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Payment',
      default: null,
    },
    razorpayPaymentId: {
      type: String,
      trim: true,
      default: null,
    },
    amount: {
      type: Number,
      default: null,
    },
    currency: {
      type: String,
      trim: true,
      uppercase: true,
      default: 'INR',
    },
    reason: {
      type: String,
      required: [true, 'Refund request reason is required'],
      trim: true,
      minlength: [1, 'Refund request reason cannot be empty'],
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
      index: true,
    },
    adminResponse: {
      type: String,
      trim: true,
      default: null,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    decisionHistory: {
      type: [decisionHistoryEntrySchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate pending requests for the same user + non-null paymentId
refundRequestSchema.index(
  { userId: 1, paymentId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: 'pending',
      paymentId: { $type: 'objectId' },
    },
  }
);

// Prevent duplicate pending general requests when paymentId is null
refundRequestSchema.index(
  { userId: 1, status: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: 'pending',
      paymentId: { $type: 'null' },
    },
  }
);

refundRequestSchema.index({ status: 1, createdAt: -1 });

export const RefundRequest =
  mongoose.models.RefundRequest || mongoose.model('RefundRequest', refundRequestSchema);
