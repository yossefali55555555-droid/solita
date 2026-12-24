import * as mine from '../services/customerComplaintService.js';
import { unauthorized } from '../utils/errors.js';

// Feature 4: the customer's page for complaints and suggestions (public).

export async function settings(_req, res) {
  res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
  res.json({ ok: true, ...(await mine.pageSettings()) });
}

const answer = (work, status = 200) => async (req, res) => {
  const body = await work(req.valid.body);
  res.set('Cache-Control', 'no-store');
  res.status(status).json({ ok: true, ...body });
};
export const send = answer(mine.sendComplaint, 201);
export const track = answer(mine.trackComplaint);
export const view = answer(mine.viewComplaint);
export const reply = answer(mine.replyToUs, 201);
export const answerSolution = answer(mine.answerSolution);

/** Before the body is read: no valid pass, no upload. */
export function requirePass(req, _res, next) {
  if (mine.readPass(req.get('x-complaint-pass'))) return next();
  next(unauthorized('انتهت مدة الصفحة. يُرجى إدخال الرقم ووسيلة التواصل مرة أخرى.', 'PASS_EXPIRED'));
}

export async function photo(req, res) {
  await mine.addPhoto(req.get('x-complaint-pass'), Buffer.isBuffer(req.body) ? req.body : null);
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ ok: true });
}
