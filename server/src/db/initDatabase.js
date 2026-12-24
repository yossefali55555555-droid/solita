import mongoose from 'mongoose';
import { allModels, CourierVisit, User } from '../models/index.js';
import { VISIT_INDEX } from '../models/CourierVisit.js';
import { ensureLedgerStart } from '../services/courierLedgerService.js';
import { ensureSingleAdminIndex } from './migrations/moderatorsPhase1.js';

const OLD_VISIT_INDEX = 'one_visit_per_order_courier_day';

/** An exchange visit on the day of the delivery is paid too: the old index refused it. */
async function replaceVisitIndex(log) {
  const names = (await CourierVisit.collection.indexes()).map((i) => i.name);
  if (!names.includes(VISIT_INDEX) || !names.includes(OLD_VISIT_INDEX)) return;
  await CourierVisit.collection.dropIndex(OLD_VISIT_INDEX);
  log(`replaced index ${OLD_VISIT_INDEX} with ${VISIT_INDEX}`);
}

/**
 * Create (or verify) every collection and index. Safe to run repeatedly:
 * it never drops collections or documents. Model.createIndexes() only
 * creates indexes that do not exist yet. The one index it removes is the old
 * visit index, after the index that replaces it exists (feature 2-3).
 *
 * Returns a report per collection.
 */
export async function initDatabase({ log = () => {} } = {}) {
  const db = mongoose.connection.db;
  if (!db) throw new Error('Database is not connected');

  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  const report = [];

  for (const model of allModels) {
    const name = model.collection.collectionName;
    let created = false;
    if (!existing.has(name)) {
      await model.createCollection();
      created = true;
    }
    await model.createIndexes();
    // One-admin index: checked migration step (skipped with a reason while
    // several admins exist), never part of the schema's own indexes.
    const singleAdmin = model === User ? await ensureSingleAdminIndex() : undefined;
    if (singleAdmin?.status === 'skipped') log(`WARNING users: one-admin index not built (${singleAdmin.reason})`);
    if (model === CourierVisit) await replaceVisitIndex(log);
    const indexes = await model.collection.indexes();
    report.push({ collection: name, created, indexes: indexes.map((i) => i.name), ...(singleAdmin ? { singleAdmin } : {}) });
    log(`${created ? 'created ' : 'verified'} ${name} (${indexes.length} indexes)`);
  }
  // Feature 2: courier balances count from the first db:init after the deploy (never earlier cash).
  await ensureLedgerStart();
  return report;
}
