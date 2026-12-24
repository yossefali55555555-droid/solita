import { conflict, notFound } from '../utils/errors.js';

/**
 * Feature 3: the administrator heard both sides and corrects or cancels a
 * rating. `part` is the sub-document the correction may touch, `fields` its
 * keys. The first values stay in `original` until they are restored.
 * A cancelled rating counts nowhere; correcting it brings it back.
 */
export async function correctRating({ Model, part, fields, answeredField, admin, id, change }) {
  const doc = await Model.findOne({ _id: id, [answeredField]: { $ne: null }, [`${part}.stars`]: { $ne: null } }).lean();
  if (!doc) throw notFound('التقييم غير موجود');
  const current = Object.fromEntries(fields.map((f) => [f, doc[part]?.[f] ?? null]));
  const set = {};
  const apply = (values) => fields.forEach((f) => { if (values[f] !== undefined) set[`${part}.${f}`] = values[f]; });

  if (change.action === 'void') {
    if (doc.voided) throw conflict('هذا التقييم ملغى بالفعل', 'ALREADY_VOIDED');
    set.voided = true;
  } else if (change.action === 'restore') {
    if (!doc.voided && !doc.original) throw conflict('التقييم على أصله بالفعل', 'NOTHING_TO_RESTORE');
    if (doc.original) apply(doc.original);
    Object.assign(set, { voided: false, original: null });
  } else {
    apply(change);
    Object.assign(set, { voided: false, original: doc.original || current });
  }
  const saved = await Model.findOneAndUpdate(
    { _id: id, updatedAt: doc.updatedAt }, // two corrections at once: the second one looks again
    { $set: set, $push: { changes: { action: change.action, reason: change.reason, by: admin._id, at: new Date() } } },
    { returnDocument: 'after' },
  ).lean();
  if (!saved) throw conflict();
  return saved;
}
