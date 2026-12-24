import * as tickets from '../services/ticketService.js';
import * as images from '../services/ticketImageService.js';
import { approvalOfTicket, decideApproval } from '../services/complaintApprovalService.js';
import { orderPhotoSummary } from '../services/orderPhotoService.js';

/** Thin handlers: every rule lives in services/ticketService.js. */
export async function recipients(req, res) {
  res.json({ items: await tickets.listRecipients(req.user) });
}
export async function list(req, res) {
  res.json(await tickets.listTickets(req.user, req.valid.query));
}
export async function create(req, res) {
  res.status(201).json({ ticket: await tickets.createTicket(req.user, req.valid.body, { viewerPhone: Boolean(req.viewer?.phone) }) });
}
export async function get(req, res) {
  const [data, approval] = await Promise.all([tickets.getTicket(req.user, req.valid.params.id), approvalOfTicket(req.user, req.valid.params.id)]);
  res.json({ ...data, approval });
}
export async function message(req, res) {
  res.json(await tickets.postMessage(req.user, req.valid.params.id, req.valid.body));
}
export async function solution(req, res) {
  res.json(await tickets.submitSolution(req.user, req.valid.params.id, req.valid.body));
}
export async function closeRequest(req, res) {
  res.json(await tickets.requestClose(req.user, req.valid.params.id, req.valid.body));
}
export async function close(req, res) {
  res.json(await tickets.closeTicket(req.user, req.valid.params.id, req.valid.body));
}
/** Feature 4: the administrator's answer to a discount or permission asked for in a complaint. */
export async function decide(req, res) {
  res.json({ approval: await decideApproval(req.user, req.valid.params.id, req.valid.body) });
}
export async function reject(req, res) {
  res.json(await tickets.rejectSolution(req.user, req.valid.params.id, req.valid.body));
}
export async function reassign(req, res) {
  res.json(await tickets.reassignTicket(req.user, req.valid.params.id, req.valid.body));
}
export async function reopen(req, res) {
  res.json(await tickets.reopenTicket(req.user, req.valid.params.id, req.valid.body));
}
export async function uploadImage(req, res) {
  res.status(201).json(await images.uploadImage(req.user, req.valid.params.id, Buffer.isBuffer(req.body) ? req.body : null));
}
export async function showImage(req, res) {
  await images.streamImage(req.user, req.valid.params.id, req.valid.params.imageId, res);
}
export async function deleteImages(req, res) {
  res.json(await images.deleteImagesByHand(req.user, req.valid.params.id));
}
export async function storage(_req, res) {
  // Feature 2-2: defect photos share the store; shown on the same page.
  const [summary, orderPhotos] = await Promise.all([images.storageSummary(), orderPhotoSummary()]);
  res.json({ ...summary, orderPhotos });
}
export async function storageDeleteClosed(req, res) {
  res.json(await images.deleteClosedImages(req.user));
}
export async function storageDeleteOlder(req, res) {
  res.json(await images.deleteOlderImages(req.user, req.valid.body.days));
}
