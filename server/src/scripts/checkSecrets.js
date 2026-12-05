import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');

const stagedOnly = process.argv.includes('--staged');

const FORBIDDEN_FILE_PATTERNS = [
  /(^|\/)\.env$/i,
  /(^|\/)\.env\.(?!example$)[^/]+$/i,
  /\.(pem|key|p12|pfx|crt)$/i,
];

const SECRET_VALUE_PATTERNS = [
  { name: 'Private Key Block', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'OpenRouter API Key', regex: /\bsk-or-v1-[A-Za-z0-9]{16,}\b/ },
  { name: 'OpenAI-style Secret Key', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{24,}\b/ },
  { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'GitHub Token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { name: 'GitHub Fine-Grained Token', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: 'AWS Access Key ID', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    name: 'MongoDB URI with embedded password',
    regex: /mongodb(?:\+srv)?:\/\/[^:\s/]+:(?!\[REDACTED\]|<|\$\{)[^@\s]{3,}@(?!(?:127\.0\.0\.1|localhost))/i,
  },
];

function collectFiles() {
  if (stagedOnly) {
    try {
      const out = execSync('git diff --cached --name-only --diff-filter=ACM', {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      return out.split(/\r?\n/).filter(Boolean);
    } catch {
      // Fallback to directory walk if not inside a git repo yet
    }
  }

  const results = [];
  const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', 'storage', 'uploads']);

  function walk(dirRel) {
    const absDir = path.join(repoRoot, dirRel);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(rel);
      } else {
        // Ignore the git-ignored local .env file during workspace walk; --staged checks if it's ever staged
        if (!stagedOnly && /(^|\/)\.env(?:\.(?!example$)[^/]+)?$/i.test(rel)) continue;
        results.push(rel);
      }
    }
  }

  walk('');
  return results;
}

const files = collectFiles();
const findings = [];

for (const relPath of files) {
  const normalized = relPath.replace(/\\/g, '/');

  for (const fileRegex of FORBIDDEN_FILE_PATTERNS) {
    if (fileRegex.test(normalized)) {
      findings.push({ file: normalized, issue: 'Sensitive file type must not be committed' });
    }
  }

  // Skip self-definition of regex patterns
  if (normalized === 'server/src/scripts/checkSecrets.js') continue;

  const absPath = path.join(repoRoot, normalized);
  if (!fs.existsSync(absPath)) continue;

  const stat = fs.statSync(absPath);
  if (stat.size > 2 * 1024 * 1024) continue;

  const content = fs.readFileSync(absPath, 'utf8');
  for (const { name, regex } of SECRET_VALUE_PATTERNS) {
    if (regex.test(content)) {
      findings.push({ file: normalized, issue: name });
    }
  }
}

if (findings.length > 0) {
  console.error('[check:secrets] Blocked! Potential secret(s) detected:');
  for (const f of findings) {
    console.error(`  - ${f.file}: ${f.issue}`);
  }
  process.exit(1);
}

console.log(`[check:secrets] Passed (${files.length} files checked, no secrets found).`);
