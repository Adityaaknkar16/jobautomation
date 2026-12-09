/**
 * Migration 0001: Separate legacy user-scoped tracker records out of `jobs` into `tracker_jobs`
 * so `jobs` hosts normalized shared public jobs exclusively, with zero user data inside `jobs`.
 */
export async function up(db) {
  const existingCols = await db.listCollections().toArray();
  const names = new Set(existingCols.map((c) => c.name));

  if (names.has('jobs')) {
    // Legacy Job records always carried `userId`; public shared jobs NEVER carry `userId`.
    const legacyDocs = await db.collection('jobs').find({ userId: { $exists: true } }).toArray();
    if (legacyDocs.length > 0) {
      const bulkTracker = legacyDocs.map((doc) => ({
        replaceOne: {
          filter: { _id: doc._id },
          replacement: doc,
          upsert: true,
        },
      }));
      for (let i = 0; i < bulkTracker.length; i += 500) {
        await db.collection('tracker_jobs').bulkWrite(bulkTracker.slice(i, i + 500), { ordered: false });
      }
      await db.collection('jobs').deleteMany({ userId: { $exists: true } });
    }

    // Drop legacy user-scoped indexes on `jobs` safely if present
    const idxs = await db.collection('jobs').indexes().catch(() => []);
    for (const idx of idxs) {
      if (idx.name !== '_id_' && /userId|canonicalUrlHash|jdFingerprint/i.test(idx.name)) {
        await db.collection('jobs').dropIndex(idx.name).catch(() => {});
      }
    }
  }
}

export async function down(db) {
  const existingCols = await db.listCollections().toArray();
  const names = new Set(existingCols.map((c) => c.name));
  if (!names.has('tracker_jobs')) return;

  const trackerDocs = await db.collection('tracker_jobs').find({}).toArray();
  if (trackerDocs.length > 0) {
    const bulk = trackerDocs.map((doc) => ({
      replaceOne: {
        filter: { _id: doc._id },
        replacement: doc,
        upsert: true,
      },
    }));
    for (let i = 0; i < bulk.length; i += 500) {
      await db.collection('jobs').bulkWrite(bulk.slice(i, i + 500), { ordered: false });
    }
  }
}
