import mongoose from 'mongoose';

const discoveryRunStateSchema = new mongoose.Schema(
  {
    lockKey: { type: String, required: true, unique: true, index: true },
    lockedByRunId: { type: String, default: '' },
    lockedUntil: { type: Date, default: null },
    cursorSourceIndex: { type: Number, default: 0 },
    cursorUserIndex: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['idle', 'running', 'paused_budget', 'completed', 'error'],
      default: 'idle',
    },
    lastRunId: { type: String, default: '' },
    lastStartedAt: { type: Date, default: null },
    lastFinishedAt: { type: Date, default: null },
    lastSummary: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

export const DiscoveryRunState = mongoose.model('DiscoveryRunState', discoveryRunStateSchema);
