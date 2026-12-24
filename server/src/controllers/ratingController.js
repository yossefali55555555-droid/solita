import * as ratings from '../services/ratingService.js';
import { correctScore as correctCustomerScore, updateRatingSettings } from '../services/customerScoreService.js';
import { paginated, paginationParams } from '../utils/pagination.js';

// Feature 3: ratings.

// ---------------------------------------------------------------- the customer's page

export async function publicOpen(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, ...(await ratings.openRating(req.valid.body)) });
}

export async function publicSend(req, res) {
  res.set('Cache-Control', 'no-store');
  await ratings.saveRating(req.valid.body);
  res.status(201).json({ ok: true });
}

// ---------------------------------------------------------------- staff

export async function forOrder(req, res) {
  res.json(await ratings.ratingsOfOrder(req.valid.params.id, req.viewer));
}

export async function sendLink(req, res) {
  res.json(await ratings.sendRatingLink(req.user, req.valid.params.id));
}

export async function page(req, res) {
  const { page: p, limit, ...filters } = req.valid.query;
  const paging = paginationParams({ page: p, limit });
  const { items, total, ...rest } = await ratings.ratingsPage(filters, paging, req.viewer);
  res.json({ ...paginated(items, total, paging), ...rest });
}

export async function settings(req, res) {
  res.json({ settings: await updateRatingSettings(req.valid.body) });
}

export async function correctRating(req, res) {
  await ratings.correctCourierPart(req.user, req.valid.params.id, req.valid.body);
  res.json({ ok: true });
}

export async function correctScore(req, res) {
  await correctCustomerScore(req.user, req.valid.params.id, req.valid.body);
  res.json({ ok: true });
}
