/** Shared words and colours of the orders follow-up (the server checks the same list of colours). */
export const TAG_COLORS = [
  ['#a65f45', 'بني'],
  ['#b42318', 'أحمر'],
  ['#a35a00', 'برتقالي'],
  ['#15803d', 'أخضر'],
  ['#0f766e', 'فيروزي'],
  ['#1d4ed8', 'أزرق'],
  ['#7c2d92', 'بنفسجي'],
  ['#69635a', 'رمادي'],
];



/** «طلب 1048 مع سارة، و1051 مع منى»: at most five by number, then a count. */
export function colleagueOrders(orders) {
  const shown = orders.slice(0, 5).map((o) => `${o.number} مع ${o.owner}`).join('، ');
  return orders.length > 5 ? `${shown}، و${orders.length - 5} غيرهم` : shown;
}
