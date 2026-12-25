import * as followUp from '../services/followUpService.js';
import { isAdmin } from '../services/permissionService.js';

export async function listTags(req, res) {
  // The archive and the usage figures are for the tags page, which is the administrator's.
  res.json({ items: await followUp.listTags({ all: Boolean(req.valid.query.all) && isAdmin(req.user) }) });
}
export async function createTag(req, res) {
  res.status(201).json({ tag: await followUp.createTag(req.user, req.valid.body) });
}
export async function updateTag(req, res) {
  res.json({ tag: await followUp.updateTag(req.valid.params.id, req.valid.body) });
}
export async function listFollowers(_req, res) {
  res.json({ items: await followUp.listFollowers() });
}
export async function counts(req, res) {
  res.json(await followUp.followUpCounts(req.user));
}
export async function setTags(req, res) {
  res.json(await followUp.setOrderTags(req.valid.params.id, req.valid.body));
}
export async function setFollowUp(req, res) {
  res.json(await followUp.setFollowUp(req.user, req.valid.params.id, req.valid.body));
}
