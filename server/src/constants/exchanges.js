/**
 * Feature 2-3: exchange (استبدال) and return without a replacement (استرجاع)
 * of an order that was already delivered. Owner's rules, 2026-12-16 and 2026-12-24.
 */
export const EXCHANGE_KINDS = Object.freeze(['exchange', 'return']);

export const EXCHANGE_REASONS = Object.freeze(['size', 'defect', 'wrong_item', 'changed_mind', 'other']);
/** The customer pays the delivery for these; size, defect and wrong item are on Solita. */
export const EXCHANGE_FEE_REASONS = Object.freeze(['changed_mind', 'other']);
/** A full return for these gives the original shipping back too. */
export const SHIPPING_REFUND_REASONS = Object.freeze(['defect', 'wrong_item']);
/** Days (Cairo calendar) after the customer received the shoe. */
export const EXCHANGE_WINDOW_DAYS = Object.freeze({ size: 14, changed_mind: 14, other: 14, defect: 45, wrong_item: 45 });

/**
 * open       created: waiting for its label, a courier, or the courier's pickup
 * out        the courier left for the customer
 * failed     the courier did not meet the customer; may go again
 * review     the courier reported (done or refused); a supervisor confirms
 * returning  confirmed; something is still on its way back to the warehouse
 * inspection the old shoe is in the warehouse, waiting to be checked
 * done / refused / cancelled   finished
 */
export const EXCHANGE_STATUSES = Object.freeze(['open', 'out', 'failed', 'review', 'returning', 'inspection', 'done', 'refused', 'cancelled']);

export const EXCHANGE_TABS = Object.freeze({
  active: ['open', 'out', 'failed', 'review', 'returning'],
  inspection: ['inspection'],
  finished: ['done', 'refused', 'cancelled'],
});

export const EXCHANGE_FAILURE_REASONS = Object.freeze(['no_answer', 'reschedule_requested', 'address_not_found', 'other']);

export const MAX_EXCHANGE_PAIRS = 6;

/**
 * Shoe-care products (foam, spray, packs) come back only when the mistake is ours: a defect or a
 * wrong item, told within 14 days. They are swapped for the same product or refunded, and never
 * offered as a replacement for a shoe (owner, 2026-12-24). On the store they all have an ADDON- SKU;
 * the name is the fallback for an order line without one. Their discount line has a price below zero.
 */
export const CARE_WINDOW_DAYS = Object.freeze({ defect: 14, wrong_item: 14 });
export const isCareProduct = ({ sku, name, price } = {}) => (sku ? /^addon-/i.test(sku) : /فوم|سبراي|خصم الباك/.test(name || '')) || Number(price) < 0;

// Feature 2-4: requests the customer sends from the storefront. A supervisor approves or rejects each one.
export const EXCHANGE_REQUEST_STATUSES = Object.freeze(['pending', 'approved', 'rejected']);
export const MAX_REQUEST_PHOTOS = 3;
export const MAX_REQUESTS_PER_ORDER = 5;
