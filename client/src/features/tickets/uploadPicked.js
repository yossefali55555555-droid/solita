import { api } from '../../services/api.js';
import { compressToWebp } from './imageCompress.js';

/**
 * Shrink and upload the picked pictures one by one; returns their ids for the message.
 * A failure of the picture store is thrown as it came (code IMAGES_UNAVAILABLE) so the
 * screen can still send the text.
 */
export async function uploadPicked(ticketId, files) {
  const ids = [];
  for (const file of files) {
    const blob = await compressToWebp(file);
    const res = await api.upload(`/tickets/${ticketId}/images`, blob);
    ids.push(res.id);
  }
  return ids;
}
