import { COLLEAGUE_HEADER } from '../constants/followUp.js';
import { ordersOfColleagues } from '../services/followUpService.js';
import { isAdmin } from '../services/permissionService.js';
import { conflict } from '../utils/errors.js';

/**
 * «الطلب ده مع (الاسم)، تكمل؟»: an edit of an order that a colleague follows is
 * answered 409 COLLEAGUE_ORDER until the employee confirms (the interface then
 * repeats the request with the header). Never a refusal: after confirming, the
 * edit goes on, its activity line is marked, and the notices are sent.
 * Runs after `validate`. Printing, reviews, cash and WhatsApp do not use it.
 */
export function colleagueGuard() {
  return async function colleagueOrder(req, _res, next) {
    const { params, body } = req.valid || {};
    const ids = params?.id ? [params.id] : body?.ids || [];
    const theirs = await ordersOfColleagues(req.user, ids);
    if (!theirs.length) return next();
    if (req.get(COLLEAGUE_HEADER) !== '1') {
      return next(
        conflict(`الطلب ده مع ${theirs[0].owner.name}`, 'COLLEAGUE_ORDER', {
          orders: theirs.map((o) => ({ number: o.number, owner: o.owner.name })),
          selected: ids.length,
          tellsManager: !isAdmin(req.user),
        }),
      );
    }
    req.colleagueOrders = theirs;
    next();
  };
}
