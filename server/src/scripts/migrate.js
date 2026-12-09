import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');
const CHANGELOG_COL = 'migrations_changelog';

export async function runMigrations(direction = 'up', dbOverride = null) {
  const db = dbOverride || mongoose.connection.db;
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.js'))
    .sort();

  const changelog = db.collection(CHANGELOG_COL);
  const appliedDocs = await changelog.find({}).toArray();
  const appliedNames = new Set(appliedDocs.map((d) => d.fileName));

  if (direction === 'status') {
    return files.map((fileName) => ({
      fileName,
      appliedAt: appliedDocs.find((d) => d.fileName === fileName)?.appliedAt || 'PENDING',
    }));
  }

  if (direction === 'up') {
    const appliedNow = [];
    for (const fileName of files) {
      if (appliedNames.has(fileName)) continue;
      const mod = await import(pathToFileURL(path.join(MIGRATIONS_DIR, fileName)).href);
      await mod.up(db, mongoose.connection.getClient());
      await changelog.insertOne({ fileName, appliedAt: new Date() });
      appliedNow.push(fileName);
    }
    return appliedNow;
  }

  if (direction === 'down') {
    const sortedApplied = [...appliedDocs].sort((a, b) =>
      String(b.fileName).localeCompare(String(a.fileName))
    );
    const target = sortedApplied[0];
    if (!target) return [];
    const mod = await import(pathToFileURL(path.join(MIGRATIONS_DIR, target.fileName)).href);
    await mod.down(db, mongoose.connection.getClient());
    await changelog.deleteOne({ fileName: target.fileName });
    return [target.fileName];
  }

  throw new Error(`Unsupported migration command "${direction}". Use up | down | status.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cmd = process.argv[2] || 'up';
  connectDB(env.mongodbUri)
    .then(async () => {
      const out = await runMigrations(cmd);
      console.log(`[migrate:${cmd}]`, JSON.stringify(out, null, 2));
    })
    .catch((err) => {
      console.error(`[migrate:${cmd}] Failed:`, err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDB();
    });
}
