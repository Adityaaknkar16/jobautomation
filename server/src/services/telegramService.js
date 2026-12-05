import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { TelegramLinkToken } from '../models/TelegramLinkToken.js';
import { Job } from '../models/Job.js';
import { Application } from '../models/Application.js';
import { ApiError } from '../utils/apiError.js';
import { decryptDataKey, hashOpaqueToken } from '../utils/encryption.js';
import { safeFetch } from '../utils/ssrf.js';
import { encryptHistoryNote, encryptJobFields } from './fieldCrypto.js';
import { computeCanonicalUrlHash, computeJdFingerprint } from './duplicateDetector.js';
import { createPostingSnapshot } from './postingSnapshot.js';
import { recordAuditLog } from './auditService.js';

/**
 * Constant-time verification of Telegram's X-Telegram-Bot-Api-Secret-Token header.
 */
export function verifyTelegramWebhookSecret(headerToken, expectedSecret = env.telegramWebhookSecret) {
  if (!headerToken || !expectedSecret) return false;
  const a = Buffer.from(String(headerToken), 'utf8');
  const b = Buffer.from(String(expectedSecret), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Send a Telegram message using SSRF-protected safeFetch (api.telegram.org only).
 */
export async function sendTelegramMessage({ chatId, text, fetchImpl = safeFetch }) {
  if (!env.telegramBotToken || !chatId) {
    return { sent: false, skipped: true };
  }
  const url = `https://api.telegram.org/bot${env.telegramBotToken}/sendMessage`;
  const res = await fetchImpl(url, {
    method: 'POST',
    allowedHosts: ['api.telegram.org'],
    timeoutMs: 8000,
    maxBytes: 256 * 1024,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: String(chatId),
      text: String(text || '').slice(0, 4096),
    }),
  });
  return { sent: Boolean(res.ok) };
}

/**
 * Generate a 10-minute one-time Telegram link code (stored hashed).
 */
export async function generateTelegramLinkCode(userId) {
  const code = crypto.randomBytes(4).toString('hex').toUpperCase();
  const codeHash = hashOpaqueToken(code);

  await TelegramLinkToken.deleteMany({ userId });
  await TelegramLinkToken.create({
    userId,
    codeHash,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });

  return {
    code,
    command: `/link ${code}`,
    expiresInMinutes: 10,
  };
}

/**
 * Extract job URL, title, company, and JD text from a forwarded Telegram message.
 */
export function parseTelegramJobMessage(rawText = '') {
  const text = String(rawText || '').trim();
  const urlMatch = text.match(/https?:\/\/[^\s)>,]+/i);
  const link = urlMatch ? urlMatch[0] : '';

  const textWithoutUrl = text.replace(link, '').trim();
  const firstLine = textWithoutUrl.split(/\r?\n/)[0] || '';

  let title = 'Captured Job';
  let company = 'Telegram Capture';

  const atMatch = firstLine.match(/^(.+?)\s+@\s+(.+)$/);
  const dashMatch = firstLine.match(/^(.+?)\s+[-|]\s+(.+)$/);
  if (atMatch) {
    title = atMatch[1].trim().slice(0, 180);
    company = atMatch[2].trim().slice(0, 140);
  } else if (dashMatch) {
    company = dashMatch[1].trim().slice(0, 140);
    title = dashMatch[2].trim().slice(0, 180);
  } else if (firstLine) {
    title = firstLine.slice(0, 180);
  } else if (link) {
    try {
      const host = new URL(link).hostname.replace(/^www\./, '');
      company = host;
    } catch {
      // keep default
    }
  }

  return {
    company,
    title,
    link,
    jdText: textWithoutUrl || text,
  };
}

/**
 * Process an incoming Telegram webhook update.
 * Enforces webhook secret, one-time linking, and ignores any unlinked chat IDs.
 */
export async function processTelegramUpdate({ update, fetchImpl = safeFetch }) {
  const message = update?.message || update?.edited_message;
  const chatId = message?.chat?.id ? String(message.chat.id) : '';
  const text = String(message?.text || '').trim();

  if (!chatId || !text) {
    return { ignored: true, reason: 'no_text_message' };
  }

  // Handle /link <CODE>
  const linkMatch = text.match(/^\/link\s+([A-Za-z0-9-]+)$/i);
  if (linkMatch) {
    const code = linkMatch[1].trim().toUpperCase();
    const tokenDoc = await TelegramLinkToken.findOneAndDelete({
      codeHash: hashOpaqueToken(code),
      expiresAt: { $gt: new Date() },
    });

    if (!tokenDoc) {
      await sendTelegramMessage({
        chatId,
        text: 'Invalid or expired JobPilot link code. Generate a fresh code in JobPilot Alerts settings.',
        fetchImpl,
      });
      return { linked: false, reason: 'invalid_code' };
    }

    await User.findByIdAndUpdate(tokenDoc.userId, {
      $set: {
        telegramChatId: chatId,
        telegramLinkedAt: new Date(),
      },
    });

    await recordAuditLog({
      userId: tokenDoc.userId,
      action: 'TELEGRAM_LINKED',
      metadata: { chatIdLast4: chatId.slice(-4) },
    });

    await sendTelegramMessage({
      chatId,
      text: 'Linked to JobPilot! Send any job link or pasted JD here to add it to your Saved tracker with a snapshot.',
      fetchImpl,
    });
    return { linked: true, userId: String(tokenDoc.userId) };
  }

  // Strict allow-list: ignore every chatId not explicitly linked to a non-locked user
  const user = await User.findOne({ telegramChatId: chatId, panicLocked: false })
    .select('+dataKeyCiphertext')
    .lean();

  if (!user) {
    return { ignored: true, reason: 'unlinked_chat_id' };
  }

  const dek = decryptDataKey(user.dataKeyCiphertext);
  const parsed = parseTelegramJobMessage(text);
  const encryptedFields = encryptJobFields(
    {
      link: parsed.link,
      location: '',
      jdText: parsed.jdText,
      notes: 'Captured via Telegram bot',
    },
    dek
  );

  const job = await Job.create({
    userId: user._id,
    company: parsed.company,
    title: parsed.title,
    source: 'Telegram',
    status: 'Saved',
    canonicalUrlHash: computeCanonicalUrlHash(parsed.link),
    jdFingerprint: computeJdFingerprint(parsed.jdText),
    ...encryptedFields,
  });

  await Application.create({
    userId: user._id,
    jobId: job._id,
    currentStatus: 'Saved',
    history: [
      {
        fromStatus: null,
        toStatus: 'Saved',
        noteEncrypted: encryptHistoryNote('Captured via Telegram bot', dek),
        source: 'manual',
        changedAt: new Date(),
      },
    ],
  });

  await createPostingSnapshot({
    userId: user._id,
    jobId: job._id,
    company: parsed.company,
    title: parsed.title,
    link: parsed.link,
    jdText: parsed.jdText,
    trigger: 'telegram',
    dek,
  });

  await sendTelegramMessage({
    chatId,
    text: `Saved to JobPilot tracker: ${parsed.title} @ ${parsed.company} (with encrypted posting snapshot).`,
    fetchImpl,
  });

  return { saved: true, jobId: String(job._id), userId: String(user._id) };
}
