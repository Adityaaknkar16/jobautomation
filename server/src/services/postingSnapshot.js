import { JobSnapshot } from '../models/JobSnapshot.js';
import { computeCanonicalUrlHash, computeJdFingerprint } from './duplicateDetector.js';
import { decryptSnapshotDoc, encryptSnapshotFields } from './fieldCrypto.js';

/**
 * Store an immutable encrypted snapshot of a job posting.
 */
export async function createPostingSnapshot({
  userId,
  jobId,
  company,
  title,
  link = '',
  jdText = '',
  postedDate = null,
  trigger = 'manual',
  dek,
}) {
  const encrypted = encryptSnapshotFields({ url: link, jdText }, dek);
  const snapshot = await JobSnapshot.create({
    userId,
    jobId,
    trigger,
    company,
    title,
    canonicalUrlHash: computeCanonicalUrlHash(link),
    jdFingerprint: computeJdFingerprint(jdText),
    postedDate: postedDate || null,
    retrievedAt: new Date(),
    ...encrypted,
  });

  return decryptSnapshotDoc(snapshot.toObject(), dek);
}

/**
 * Simple deterministic line diff between two posting snapshot texts.
 */
export function computeLineDiff(olderText = '', newerText = '') {
  const oldLines = String(olderText || '').split(/\r?\n/);
  const newLines = String(newerText || '').split(/\r?\n/);

  const m = oldLines.length;
  const n = newLines.length;

  // Guard DP matrix memory on very large texts by falling back to line-set diff above 400 lines
  if (m > 400 || n > 400) {
    const oldSet = new Set(oldLines);
    const newSet = new Set(newLines);
    const diff = [];
    for (const line of oldLines) {
      if (!newSet.has(line)) diff.push({ type: 'removed', line });
    }
    for (const line of newLines) {
      diff.push({ type: oldSet.has(line) ? 'unchanged' : 'added', line });
    }
    return {
      lines: diff,
      addedCount: diff.filter((d) => d.type === 'added').length,
      removedCount: diff.filter((d) => d.type === 'removed').length,
    };
  }

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      lines.push({ type: 'unchanged', line: oldLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'removed', line: oldLines[i] });
      i += 1;
    } else {
      lines.push({ type: 'added', line: newLines[j] });
      j += 1;
    }
  }
  while (i < m) {
    lines.push({ type: 'removed', line: oldLines[i] });
    i += 1;
  }
  while (j < n) {
    lines.push({ type: 'added', line: newLines[j] });
    j += 1;
  }

  return {
    lines,
    addedCount: lines.filter((d) => d.type === 'added').length,
    removedCount: lines.filter((d) => d.type === 'removed').length,
  };
}
