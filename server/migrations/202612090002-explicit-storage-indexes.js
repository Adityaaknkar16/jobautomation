/**
 * Migration 0002: Explicitly create all required compound, unique, sparse, text, and TTL indexes
 * across `jobs`, `job_versions`, `companies`, `discovery_runs`, `user_jobs`, `manual_jobs`,
 * `raw_payloads`, and `ingest_errors`.
 */
export async function up(db) {
  await db.collection('jobs').createIndexes([
    { key: { fingerprint: 1 }, unique: true, name: 'fingerprint_unique' },
    { key: { canonicalUrl: 1 }, unique: true, sparse: true, name: 'canonicalUrl_unique_sparse' },
    { key: { status: 1, postedAt: -1 }, name: 'status_postedAt' },
    { key: { normalizedTitle: 1, status: 1 }, name: 'normalizedTitle_status' },
    { key: { skills: 1 }, name: 'skills_1' },
    { key: { 'locations.country': 1, 'locations.city': 1 }, name: 'locations_country_city' },
    { key: { companyId: 1 }, name: 'companyId_1' },
    { key: { lastSeenAt: 1 }, name: 'lastSeenAt_1' },
    {
      key: { title: 'text', company: 'text', descriptionText: 'text' },
      weights: { title: 10, company: 4, descriptionText: 1 },
      name: 'jobs_text_search_idx',
    },
  ]);

  await db.collection('job_versions').createIndexes([
    { key: { jobId: 1, changedAt: -1 }, name: 'jobId_changedAt' },
  ]);

  await db.collection('companies').createIndexes([
    { key: { normalizedName: 1 }, unique: true, name: 'normalizedName_unique' },
    { key: { isActive: 1, lastCheckedAt: 1 }, name: 'isActive_lastCheckedAt' },
  ]);

  await db.collection('discovery_runs').createIndexes([
    { key: { startedAt: 1 }, expireAfterSeconds: 30 * 24 * 60 * 60, name: 'startedAt_ttl_30d' },
  ]);

  await db.collection('user_jobs').createIndexes([
    {
      key: { userId: 1, jobId: 1 },
      unique: true,
      partialFilterExpression: { jobId: { $type: 'objectId' } },
      name: 'userId_jobId_unique_partial',
    },
    { key: { userId: 1, status: 1, statusUpdatedAt: -1 }, name: 'userId_status_statusUpdatedAt' },
    { key: { userId: 1, matchScore: -1, _id: -1 }, name: 'userId_matchScore_id' },
    {
      key: { userId: 1, followUpAt: 1 },
      partialFilterExpression: { followUpAt: { $type: 'date' } },
      name: 'userId_followUpAt_partial',
    },
  ]);

  await db.collection('manual_jobs').createIndexes([
    { key: { userId: 1, createdAt: -1 }, name: 'userId_createdAt' },
    { key: { userId: 1, fingerprint: 1 }, name: 'userId_fingerprint' },
  ]);

  await db.collection('raw_payloads').createIndexes([
    { key: { createdAt: 1 }, expireAfterSeconds: 7 * 24 * 60 * 60, name: 'createdAt_ttl_7d' },
    { key: { sourceId: 1, createdAt: -1 }, name: 'sourceId_createdAt' },
  ]);

  await db.collection('ingest_errors').createIndexes([
    { key: { createdAt: 1 }, expireAfterSeconds: 14 * 24 * 60 * 60, name: 'createdAt_ttl_14d' },
    { key: { source: 1, createdAt: -1 }, name: 'source_createdAt' },
  ]);
}

export async function down(db) {
  const targets = [
    ['jobs', ['fingerprint_unique', 'canonicalUrl_unique_sparse', 'status_postedAt', 'normalizedTitle_status', 'skills_1', 'locations_country_city', 'companyId_1', 'lastSeenAt_1', 'jobs_text_search_idx']],
    ['job_versions', ['jobId_changedAt']],
    ['companies', ['normalizedName_unique', 'isActive_lastCheckedAt']],
    ['discovery_runs', ['startedAt_ttl_30d']],
    ['user_jobs', ['userId_jobId_unique_partial', 'userId_status_statusUpdatedAt', 'userId_matchScore_id', 'userId_followUpAt_partial']],
    ['manual_jobs', ['userId_createdAt', 'userId_fingerprint']],
    ['raw_payloads', ['createdAt_ttl_7d', 'sourceId_createdAt']],
    ['ingest_errors', ['createdAt_ttl_14d', 'source_createdAt']],
  ];
  for (const [col, idxNames] of targets) {
    for (const name of idxNames) {
      await db.collection(col).dropIndex(name).catch(() => {});
    }
  }
}
