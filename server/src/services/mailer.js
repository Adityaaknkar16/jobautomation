import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

let transporter = null;
const devOutbox = [];

function getTransporter() {
  if (transporter) return transporter;
  if (!env.smtp.host) return null;

  transporter = nodemailer.createTransport({
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.secure,
    auth: env.smtp.user
      ? {
          user: env.smtp.user,
          pass: env.smtp.pass,
        }
      : undefined,
  });
  return transporter;
}

/**
 * Send transactional security email via SMTP, or store in bounded local dev outbox when SMTP is unconfigured.
 * Never logs tokens or email bodies to stdout.
 */
export async function sendTransactionalEmail({ to, subject, text, html, meta = {}, strict = false }) {
  const smtp = getTransporter();
  if (smtp) {
    await smtp.sendMail({
      from: env.smtp.from,
      to,
      subject,
      text,
      html,
    });
    logger.info({ event: 'mail_sent', kind: meta.kind || 'transactional' });
    return { delivered: true, transport: 'smtp' };
  }

  if (env.isProd) {
    if (strict || env.requireEmailVerification) {
      throw new Error('SMTP_HOST is required in production to send security emails.');
    }
    logger.warn({
      event: 'mail_skipped_no_smtp',
      kind: meta.kind || 'transactional',
    });
    return { delivered: false, transport: 'unconfigured' };
  }

  devOutbox.unshift({
    id: String(Date.now()),
    subject,
    text,
    meta,
    createdAt: new Date().toISOString(),
  });
  if (devOutbox.length > 25) devOutbox.pop();

  logger.info({ event: 'mail_queued_dev_outbox', kind: meta.kind || 'transactional' });
  return { delivered: true, transport: 'dev-outbox' };
}

export function getDevOutboxEntries() {
  return [...devOutbox];
}

export function clearDevOutbox() {
  devOutbox.length = 0;
}
