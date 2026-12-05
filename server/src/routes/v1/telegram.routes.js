import express from 'express';
import { User } from '../../models/User.js';
import { TelegramLinkToken } from '../../models/TelegramLinkToken.js';
import { requireAuth } from '../../middleware/auth.js';
import { authLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  generateTelegramLinkCode,
  processTelegramUpdate,
  verifyTelegramWebhookSecret,
} from '../../services/telegramService.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();

/**
 * Public Telegram bot webhook (validates X-Telegram-Bot-Api-Secret-Token on every call).
 */
router.post(
  '/webhook',
  authLimiter,
  asyncHandler(async (req, res) => {
    const headerSecret = req.get('x-telegram-bot-api-secret-token');
    if (!verifyTelegramWebhookSecret(headerSecret)) {
      throw ApiError.unauthorized('Invalid Telegram webhook secret token.', 'TELEGRAM_SECRET_INVALID');
    }

    const result = await processTelegramUpdate({ update: req.body });
    return sendSuccess(res, result);
  })
);

router.use(requireAuth);

router.get(
  '/status',
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id).lean();
    return sendSuccess(res, {
      linked: Boolean(user?.telegramChatId),
      linkedAt: user?.telegramLinkedAt || null,
    });
  })
);

router.post(
  '/link-code',
  asyncHandler(async (req, res) => {
    const data = await generateTelegramLinkCode(req.user.id);
    return sendSuccess(res, data);
  })
);

router.post(
  '/unlink',
  asyncHandler(async (req, res) => {
    await User.findByIdAndUpdate(req.user.id, {
      $set: { telegramChatId: null, telegramLinkedAt: null },
    });
    await TelegramLinkToken.deleteMany({ userId: req.user.id });
    await recordAuditLog({ userId: req.user.id, action: 'TELEGRAM_UNLINKED', req });
    return sendSuccess(res, { linked: false });
  })
);

export default router;
