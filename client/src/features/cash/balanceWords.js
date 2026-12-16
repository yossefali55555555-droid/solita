/** Feature 2: the words next to a courier balance. Positive = owed to him; negative = he holds cash. */
export function balanceWords(minor, { courierView = false } = {}) {
  if (!minor) return 'الرصيد صفر';
  if (minor > 0) return courierView ? 'ليك عندنا' : 'له عندنا';
  return courierView ? 'عليك' : 'عليه';
}
