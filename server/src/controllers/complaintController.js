import * as approvals from '../services/complaintApprovalService.js';
import * as complaints from '../services/complaintService.js';
import { complaintStats } from '../services/complaintUpkeepService.js';
import { paginated, paginationParams } from '../utils/pagination.js';

// Feature 4: complaints and suggestions, our staff's side.

export async function list(req, res) {
  const { page, limit, ...filters } = req.valid.query;
  const paging = paginationParams({ page, limit });
  const { items, total, counts } = await complaints.listComplaints(req.user, filters, paging, req.viewer);
  res.json({ ...paginated(items, total, paging), counts });
}

export async function stats(req, res) {
  res.json(await complaintStats(req.valid.query));
}

export async function handlers(_req, res) {
  res.json({ items: await complaints.listHandlers() });
}

/** Only the number and the id: a complaint about our service disappears from whoever wrote it down. */
export async function create(req, res) {
  const c = await complaints.createForCustomer(req.user, req.valid.body);
  res.status(201).json({ complaint: { id: String(c._id), number: c.number, kind: c.kind, name: c.name, phone: c.phoneNormalized, emailed: Boolean(c.email) } });
}

export async function get(req, res) {
  res.json(await complaints.getComplaint(req.user, req.valid.params.id, req.viewer));
}

/** After a change the screen loads the complaint again. */
const done = (work) => async (req, res) => {
  await work(req.user, req.valid.params, req.valid.body);
  res.json({ ok: true });
};
export const message = done((user, { id }, body) => complaints.addMessage(user, id, body));
export const assign = done((user, { id }, body) => complaints.assignComplaint(user, id, body));
export const move = done((user, { id }, body) => complaints.moveComplaint(user, id, body));
export const askApproval = done((user, { id }, body) => approvals.askApproval(user, id, body));
export const tell = done((user, { id, approvalId }, body) => approvals.tellCustomer(user, id, approvalId, body));
