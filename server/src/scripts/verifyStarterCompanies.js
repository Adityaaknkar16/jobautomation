import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeFetch } from '../utils/ssrf.js';
import { discoverFromAdapter } from './discovery/adapters.js';
import { BUNDLED_300_COMPANIES } from './discovery/starterCompanies.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Verify a list of starter company ATS boards against live APIs, returning passed and dropped entries.
 */
export async function verifyCompanyBoardList(
  entries = BUNDLED_300_COMPANIES,
  { fetchImpl = safeFetch, concurrency = 8, rateLimitMs = 250, timeoutMs = 8000 } = {}
) {
  const verified = [];
  const dropped = [];

  for (let i = 0; i < entries.length; i += concurrency) {
    const slice = entries.slice(i, i + concurrency);
    const settled = await Promise.allSettled(
      slice.map(async (entry) => {
        const res = await Promise.race([
          discoverFromAdapter(
            {
              platform: entry.platform,
              companyIdentifier: entry.companyIdentifier,
              name: entry.name,
            },
            { fetchImpl, useCache: false, rateLimitMs }
          ),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs)
          ),
        ]);
        return { entry, rawCount: res?.rawCount || 0 };
      })
    );

    settled.forEach((outcome, idx) => {
      const entry = slice[idx];
      if (outcome.status === 'fulfilled') {
        verified.push({ ...entry, jobCount: outcome.value.rawCount });
      } else {
        dropped.push({
          ...entry,
          reason: outcome.reason?.message || 'Verification failed',
        });
      }
    });
  }

  return { verified, dropped };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const shouldPrune = process.argv.includes('--prune');
  verifyCompanyBoardList(BUNDLED_300_COMPANIES)
    .then(async ({ verified, dropped }) => {
      console.log(
        `[verify:companies] Total=${BUNDLED_300_COMPANIES.length} Verified=${verified.length} Dropped=${dropped.length}`
      );
      if (dropped.length > 0) {
        console.log(
          '[verify:companies] Failed slugs:',
          dropped.slice(0, 25).map((d) => `${d.platform}:${d.companyIdentifier} (${d.reason})`)
        );
      }
      if (shouldPrune && dropped.length > 0) {
        const outPath = path.resolve(__dirname, '../services/discovery/verifiedCompanies.json');
        await fs.writeFile(outPath, JSON.stringify(verified, null, 2), 'utf8');
        console.log(`[verify:companies] Wrote pruned verified list (${verified.length}) to ${outPath}`);
      }
      if (verified.length === 0) process.exitCode = 1;
    })
    .catch((err) => {
      console.error('[verify:companies] Fatal error:', err);
      process.exitCode = 1;
    });
}
