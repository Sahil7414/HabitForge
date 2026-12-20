import mongoose from 'mongoose';

const ADMIN_AUDIT_ACTIONS = [
  'GRANT_PREMIUM',
  'SWITCH_TO_FREE',
  'REVOKE_ADMIN_PREMIUM',
  'APPROVE_REFUND',
  'REJECT_REFUND',
  'UPDATE_USER_STATUS',
];

const adminAuditLogSchema = new mongoose.Schema(
  {
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    adminEmail: {
      type: String,
      required: [true, 'Admin email snapshot is required'],
      trim: true,
      lowercase: true,
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    action: {
      type: String,
      required: true,
      enum: ADMIN_AUDIT_ACTIONS,
      index: true,
    },
    previousState: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    newState: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    reason: {
      type: String,
      required: [true, 'Audit reason is required'],
      trim: true,
      minlength: [1, 'Audit reason cannot be empty'],
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

adminAuditLogSchema.index({ targetUserId: 1, createdAt: -1 });
adminAuditLogSchema.index({ adminId: 1, createdAt: -1 });
adminAuditLogSchema.index({ action: 1, createdAt: -1 });

function rejectMutation(next) {
  next(new Error('AdminAuditLog records are append-only and cannot be modified or deleted.'));
}

adminAuditLogSchema.pre('updateOne', rejectMutation);
adminAuditLogSchema.pre('updateMany', rejectMutation);
adminAuditLogSchema.pre('findOneAndUpdate', rejectMutation);
adminAuditLogSchema.pre('deleteOne', rejectMutation);
adminAuditLogSchema.pre('deleteMany', rejectMutation);
adminAuditLogSchema.pre('findOneAndDelete', rejectMutation);

export { ADMIN_AUDIT_ACTIONS };
export const AdminAuditLog =
  mongoose.models.AdminAuditLog || mongoose.model('AdminAuditLog', adminAuditLogSchema);
