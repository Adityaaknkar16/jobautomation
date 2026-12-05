import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  CONTACT_RELATIONSHIPS,
  Contact,
  OUTREACH_STATUSES,
  REFERRAL_STATUSES,
} from '../../models/Contact.js';
import { Job } from '../../models/Job.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptContactDoc,
  encryptContactFields,
} from '../../services/fieldCrypto.js';

const router = express.Router();
router.use(requireAuth);

const safeOptionalUrl = z
  .string()
  .trim()
  .max(500)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL must begin with http:// or https://' }
  );

const contactBodySchema = z.object({
  name: z.string().trim().min(1, 'Contact name is required').max(120),
  company: z.string().trim().min(1, 'Company is required').max(160),
  role: z.string().trim().max(160).optional().default(''),
  relationship: z.enum(CONTACT_RELATIONSHIPS).optional().default('recruiter'),
  referralStatus: z.enum(REFERRAL_STATUSES).optional().default('none'),
  outreachStatus: z.enum(OUTREACH_STATUSES).optional().default('not_contacted'),
  email: z.union([z.literal(''), z.string().trim().email()]).optional().default(''),
  phone: z.string().trim().max(40).optional().default(''),
  linkedinUrl: safeOptionalUrl.optional().default(''),
  notes: z.string().max(10000).optional().default(''),
  followUpIntervalDays: z.coerce.number().int().min(1).max(90).optional().default(7),
  nextFollowUpAt: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  linkedJobIds: z
    .array(z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid job ID' }))
    .max(20)
    .optional()
    .default([]),
});

const contactPatchSchema = contactBodySchema.partial();

const markContactedSchema = z.object({
  outreachStatus: z.enum(OUTREACH_STATUSES).optional().default('sent'),
  referralStatus: z.enum(REFERRAL_STATUSES).optional(),
  nextFollowUpAt: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  note: z.string().trim().max(1000).optional().default(''),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid contact ID' }),
});

async function verifyOwnedJobIds(userId, jobIds = []) {
  if (!jobIds || jobIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(jobIds.map(String)));
  const owned = await Job.find({ _id: { $in: uniqueIds }, userId }).select('_id').lean();
  if (owned.length !== uniqueIds.length) {
    throw ApiError.notFound('One or more linked jobs could not be found.');
  }
  return owned.map((j) => j._id);
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const filter = { userId: req.user.id };
    if (req.query.relationship && CONTACT_RELATIONSHIPS.includes(req.query.relationship)) {
      filter.relationship = req.query.relationship;
    }

    const [docs, jobsWithFollowUp] = await Promise.all([
      Contact.find(filter)
        .populate('linkedJobIds', 'company title status')
        .sort({ nextFollowUpAt: 1, updatedAt: -1 })
        .limit(200)
        .lean(),
      Job.find({
        userId: req.user.id,
        followUpDate: { $ne: null },
        status: { $nin: ['Rejected', 'Offer'] },
      })
        .sort({ followUpDate: 1 })
        .limit(50)
        .lean(),
    ]);

    const now = new Date();
    const endOfToday = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999)
    );

    let contacts = docs.map((d) => ({
      ...decryptContactDoc(d, req.userDek),
      linkedJobs: Array.isArray(d.linkedJobIds)
        ? d.linkedJobIds.filter((j) => j && typeof j === 'object' && j.company)
        : [],
    }));

    const q = String(req.query.q || '').trim().toLowerCase();
    if (q) {
      contacts = contacts.filter((c) =>
        [c.name, c.company, c.role, c.email, c.notes, c.relationship]
          .filter(Boolean)
          .some((val) => val.toLowerCase().includes(q))
      );
    }

    if (req.query.dueOnly === 'true') {
      contacts = contacts.filter(
        (c) => c.nextFollowUpAt && new Date(c.nextFollowUpAt).getTime() <= endOfToday.getTime()
      );
    }

    const overdueContacts = contacts.filter(
      (c) => c.nextFollowUpAt && new Date(c.nextFollowUpAt).getTime() < now.getTime()
    );
    const dueTodayContacts = contacts.filter((c) => {
      if (!c.nextFollowUpAt) return false;
      const t = new Date(c.nextFollowUpAt).getTime();
      return t >= now.getTime() && t <= endOfToday.getTime();
    });
    const overdueJobs = jobsWithFollowUp
      .filter((j) => new Date(j.followUpDate).getTime() <= endOfToday.getTime())
      .map((j) => ({
        _id: j._id,
        company: j.company,
        title: j.title,
        status: j.status,
        followUpDate: j.followUpDate,
      }));

    return sendSuccess(res, {
      contacts,
      followUpSummary: {
        overdueContactsCount: overdueContacts.length,
        dueTodayContactsCount: dueTodayContacts.length,
        dueJobsCount: overdueJobs.length,
        dueJobs: overdueJobs,
      },
    });
  })
);

router.post(
  '/',
  validate({ body: contactBodySchema }),
  asyncHandler(async (req, res) => {
    const verifiedJobIds = await verifyOwnedJobIds(req.user.id, req.body.linkedJobIds);
    const encrypted = encryptContactFields(
      {
        name: req.body.name,
        email: req.body.email,
        phone: req.body.phone,
        linkedinUrl: req.body.linkedinUrl,
        notes: req.body.notes,
      },
      req.userDek
    );

    const created = await Contact.create({
      userId: req.user.id,
      company: req.body.company,
      role: req.body.role,
      relationship: req.body.relationship,
      referralStatus: req.body.referralStatus,
      outreachStatus: req.body.outreachStatus,
      followUpIntervalDays: req.body.followUpIntervalDays,
      nextFollowUpAt: req.body.nextFollowUpAt || null,
      linkedJobIds: verifiedJobIds,
      ...encrypted,
    });

    return sendSuccess(res, { contact: decryptContactDoc(created.toObject(), req.userDek) }, 201);
  })
);

router.patch(
  '/:id',
  validate({ params: idParamSchema, body: contactPatchSchema }),
  asyncHandler(async (req, res) => {
    const existing = await Contact.findOne({ _id: req.params.id, userId: req.user.id });
    if (!existing) throw ApiError.notFound('Contact not found.');

    if (req.body.linkedJobIds !== undefined) {
      existing.linkedJobIds = await verifyOwnedJobIds(req.user.id, req.body.linkedJobIds);
    }

    for (const k of [
      'company',
      'role',
      'relationship',
      'referralStatus',
      'outreachStatus',
      'followUpIntervalDays',
    ]) {
      if (req.body[k] !== undefined) existing[k] = req.body[k];
    }
    if (req.body.nextFollowUpAt !== undefined) {
      existing.nextFollowUpAt = req.body.nextFollowUpAt ? new Date(req.body.nextFollowUpAt) : null;
    }

    const encrypted = encryptContactFields(
      {
        name: req.body.name,
        email: req.body.email,
        phone: req.body.phone,
        linkedinUrl: req.body.linkedinUrl,
        notes: req.body.notes,
      },
      req.userDek
    );
    Object.assign(existing, encrypted);

    await existing.save();
    return sendSuccess(res, { contact: decryptContactDoc(existing.toObject(), req.userDek) });
  })
);

router.post(
  '/:id/mark-contacted',
  validate({ params: idParamSchema, body: markContactedSchema }),
  asyncHandler(async (req, res) => {
    const contact = await Contact.findOne({ _id: req.params.id, userId: req.user.id });
    if (!contact) throw ApiError.notFound('Contact not found.');

    const now = new Date();
    contact.lastContactedAt = now;
    contact.outreachStatus = req.body.outreachStatus;
    if (req.body.referralStatus !== undefined) {
      contact.referralStatus = req.body.referralStatus;
    }

    if (req.body.nextFollowUpAt !== undefined) {
      contact.nextFollowUpAt = req.body.nextFollowUpAt ? new Date(req.body.nextFollowUpAt) : null;
    } else if (contact.outreachStatus === 'cold' || contact.referralStatus === 'declined') {
      contact.nextFollowUpAt = null;
    } else {
      const days = contact.followUpIntervalDays || 7;
      contact.nextFollowUpAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    }

    if (req.body.note) {
      const decoded = decryptContactDoc(contact.toObject(), req.userDek);
      const updatedNotes = [
        decoded.notes,
        `[${now.toISOString().slice(0, 10)}] ${req.body.note}`,
      ]
        .filter(Boolean)
        .join('\n');
      const enc = encryptContactFields({ notes: updatedNotes }, req.userDek);
      contact.notesEncrypted = enc.notesEncrypted;
    }

    await contact.save();
    return sendSuccess(res, { contact: decryptContactDoc(contact.toObject(), req.userDek) });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await Contact.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Contact not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
