import { env } from './src/config/env.js';

function getDatabaseName(uri) {
  try {
    const u = new URL(uri);
    return u.pathname.replace(/^\/+/, '') || 'jobpilot';
  } catch {
    return 'jobpilot';
  }
}

export default {
  mongodb: {
    url: env.mongodbUri,
    databaseName: getDatabaseName(env.mongodbUri),
  },
  migrationsDir: 'migrations',
  changelogCollectionName: 'migrations_changelog',
  migrationFileExtension: '.js',
  useFileHash: false,
  moduleSystem: 'esm',
};
