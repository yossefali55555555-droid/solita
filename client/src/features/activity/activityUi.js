import { DELIVERY_STATUS_LABELS, SOURCE_STATUS_LABELS, label } from '../../utils/labels.js';

export const SEVERITY = { normal: ['neutral', 'عادي'], danger: ['warning', 'خطر'], security: ['danger', 'أمني'] };

const WORDS = {
  status: (v) => (v === 'reopen_pending' ? 'بانتظار إعادة الفتح' : label(DELIVERY_STATUS_LABELS, v)),
  stage: (v) => label(SOURCE_STATUS_LABELS, v),
  courier: (v) => `المندوب ${v || 'غير معيّن'}`,
  owner: (v) => `المتابعة: ${v}`,
  done: (v) => `المتابعة ${v ? 'خلص' : 'مفتوح'}`,
  tags: (v) => (v.length ? v.join('، ') : 'بلا علامات'),
  isTest: (v) => (v ? 'تجريبي' : 'مش تجريبي'),
};

/** The state in words, '' when there is none, or null when it holds a field with no words here. */
export function readable(state) {
  if (!state) return '';
  const entries = Object.entries(state).filter(([, v]) => v !== undefined);
  if (entries.some(([k]) => !WORDS[k])) return null;
  return entries.map(([k, v]) => WORDS[k](v)).join('، ');
}
