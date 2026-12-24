/**
 * Feature 3: the customer rates his delivered order at /rate/<key>.
 * A page of its own (no dashboard code, no cookies): it asks the server what
 * the key opens, shows the questions, and sends the answers once.
 */
(() => {
  'use strict';

  /** What the complaint page starts with, by the help shown. */
  const COMPLAINT = { overall: 'other', courier: 'courier', money: 'payment', parcel: 'delivery', onTime: 'delivery', shoe: 'product', product: 'product', packaging: 'product', ordering: 'site', again: 'other' };

  const T = {
    ar: {
      dir: 'rtl', other: 'English', page: 'سوليتا | قيّموا تجربتكم',
      title: 'كيف كانت تجربتكم؟', lead: (n) => `طلبكم رقم ${n}. لن يستغرق التقييم أكثر من دقيقة.`,
      optional: '(اختياري، ويمكن اختيار أكثر من إجابة)', note: 'ملاحظات (اختياري)', noteFor: (q) => `ملاحظات على سؤال: ${q}`,
      send: 'إرسال التقييم', sending: 'جارٍ الإرسال…', need: (n) => `يُرجى الإجابة عن السؤال رقم ${n}`, star: (n) => `${n} من 5`,
      thanks: 'شكرًا لكم', sent: 'وصلنا تقييمكم، ونسعد بخدمتكم دائمًا.', already: 'وصلنا تقييمكم لهذا الطلب من قبل.',
      loading: 'جارٍ التحميل…', wrong: 'الرابط غير صحيح أو انتهت مدته', helpTitle: 'قد يفيدكم أيضًا', go: { exchange: 'طلب استبدال أو استرجاع', complaint: 'تقديم شكوى', sizes: 'جدول المقاسات', wa: 'التواصل عبر واتساب' },
      waText: (n, topics) => `مرحبًا سوليتا، بخصوص الطلب رقم ${n}${topics.length ? `: ${topics.join('، ')}` : ''}.`,
      help: {
        overall: ['نعتذر عن ذلك. يسعدنا أن نسمع منكم ونساعدكم في حل المشكلة.', 'أود مشاركة ملاحظة عن تجربتي'],
        courier: ['نعتذر عمّا حدث. يمكنكم التحدث مع الإدارة مباشرةً، ولن يطّلع المندوب على تقييمكم.', 'أود التحدث عن تعامل المندوب'],
        money: ['إذا كان هناك خطأ في المبلغ أو الباقي، فراسلونا وسنراجعه مع طلبكم.', 'توجد مشكلة في المبلغ أو الباقي'],
        parcel: ['إذا وصل المنتج متضررًا، فيمكنكم طلب استبداله أو استرجاعه، أو إرسال صورة لنا.', 'وصل الطرد بحالة غير جيدة'],
        called: ['نعتذر عن ذلك. تصل إجابتكم إلى الإدارة مباشرةً لتحسين التوصيل.'],
        onTime: ['نعتذر عن التأخير. إذا سبّب لكم مشكلة، فأخبرونا بما حدث.', 'تأخر وصول الطلب'],
        shoe: ['إذا كان في الحذاء عيب، أو وصلكم منتج غير الذي طلبتموه، فيمكنكم طلب استبداله أو استرجاعه.', 'الحذاء أقل من المتوقع'],
        product: ['نعتذر عن ذلك. أرسلوا لنا صورة، وسنراجعها ونساعدكم.', 'توجد مشكلة في المنتج'],
        size: ['يمكنكم طلب استبدال المقاس خلال 14 يومًا من الاستلام دون رسوم توصيل، ما دام الحذاء لم يُستخدم خارج المنزل.', 'المقاس غير مناسب'],
        sizeLate: ['انتهت مدة استبدال المقاس (14 يومًا من الاستلام). يساعدكم جدول المقاسات على اختيار الأنسب في المرة القادمة.', 'المقاس غير مناسب'],
        packaging: ['نعتذر عن ذلك. إذا تأثر المنتج، فأرسلوا لنا صورة وسنساعدكم.', 'التغليف يحتاج إلى تحسين'],
        ordering: ['يمكننا مساعدتكم خطوة بخطوة في طلبكم القادم.', 'واجهت صعوبة في الطلب من الموقع'],
        again: ['يهمنا أن نعرف السبب، ويسعدنا أن نجد حلًا معكم.', 'أود توضيح ما لم يعجبني'],
      },
      wrongText: 'يُرجى فتح الرابط من الرسالة كما هو، أو التواصل معنا عبر واتساب.',
      offline: 'تعذّر الاتصال. يُرجى التحقق من الإنترنت ثم المحاولة مرة أخرى.', busy: 'محاولات كثيرة. يُرجى الانتظار دقيقة ثم المحاولة مرة أخرى.', failed: 'تعذّر إرسال التقييم. يُرجى المحاولة مرة أخرى.', retry: 'إعادة المحاولة',
      bad: ['ما الذي لم يعجبكم؟', { attitude: 'أسلوب التعامل', rushed: 'الاستعجال أثناء التسليم', money: 'مشكلة في المبلغ أو الباقي', parcel: 'حالة الطرد عند الاستلام', other: 'سبب آخر' }],
      good: ['ما الذي أعجبكم؟', { respectful: 'محترم ومتعاون', punctual: 'الالتزام بالموعد', clear_contact: 'التواصل قبل الوصول', parcel_care: 'الحرص على سلامة الطلب' }],
      q: {
        overall: ['كيف كانت تجربتكم مع سوليتا بشكل عام؟'],
        courier: ['كيف كان تعامل المندوب معكم؟'],
        called: ['هل اتصل بكم المندوب قبل الوصول؟', { yes: 'نعم', no: 'لا' }],
        onTime: ['هل وصل الطلب في الموعد المتفق عليه؟', { yes: 'نعم', late: 'تأخر قليلًا', very_late: 'تأخر كثيرًا' }],
        shoe: ['كيف وجدتم الحذاء مقارنةً بصوره على الموقع؟', { better: 'أفضل من الصور', same: 'مطابق للصور', worse: 'أقل من المتوقع' }],
        size: ['كيف كان المقاس؟', { fit: 'مناسب', small: 'أصغر من المتوقع', large: 'أكبر من المتوقع' }],
        packaging: ['كيف كان التغليف؟', { excellent: 'ممتاز', good: 'جيد', poor: 'يحتاج إلى تحسين' }],
        ordering: ['كيف كان الطلب من الموقع؟', { easy: 'سهل', ok: 'مقبول', hard: 'صعب' }],
        again: ['هل تفكرون في الشراء من سوليتا مرة أخرى؟', { yes: 'نعم', maybe: 'ربما', no: 'لا' }],
      },
      last: 'هل لديكم ملاحظة أو اقتراح آخر؟', lastHint: 'اكتبوا ملاحظتكم هنا (اختياري)',
    },
    en: {
      dir: 'ltr', other: 'العربية', page: 'Solita | Rate your experience',
      title: 'How was your experience?', lead: (n) => `Order ${n}. This takes less than a minute.`,
      optional: '(optional, choose as many as you like)', note: 'Notes (optional)', noteFor: (q) => `Notes on: ${q}`,
      send: 'Send rating', sending: 'Sending…', need: (n) => `Please answer question ${n}`, star: (n) => `${n} of 5`,
      thanks: 'Thank you', sent: 'We received your rating.', already: 'We already received your rating for this order.',
      loading: 'Loading…', wrong: 'This link is wrong or has expired', helpTitle: 'This may help', go: { exchange: 'Request an exchange or return', complaint: 'File a complaint', sizes: 'Size guide', wa: 'Contact us on WhatsApp' },
      waText: (n, topics) => `Hello Solita, about order ${n}${topics.length ? `: ${topics.join(', ')}` : ''}.`,
      help: {
        overall: ['We are sorry. We would like to hear from you and help solve the problem.', 'I would like to share a note about my experience'],
        courier: ['We are sorry about that. You can talk to the management directly, and the courier will not see your rating.', 'I would like to talk about how the courier treated me'],
        money: ['If the amount or the change was wrong, message us and we will check it with your order.', 'There is a problem with the amount or change'],
        parcel: ['If the product arrived damaged, you can request an exchange or a return, or send us a photo.', 'The parcel arrived in bad condition'],
        called: ['We are sorry about that. Your answer goes straight to the management to improve delivery.'],
        onTime: ['We are sorry for the delay. If it caused you a problem, tell us what happened.', 'My order arrived late'],
        shoe: ['If the shoe has a defect or you received a different item, you can request an exchange or a return.', 'The shoe is below expectations'],
        product: ['We are sorry about that. Send us a photo, and we will check it and help.', 'There is a problem with the product'],
        size: ['You can request another size within 14 days of delivery with no delivery fee, as long as the shoe was not worn outdoors.', 'The size does not fit'],
        sizeLate: ['The time to exchange the size has passed (14 days from delivery). The size guide will help you choose next time.', 'The size does not fit'],
        packaging: ['We are sorry about that. If the product was affected, send us a photo and we will help.', 'The packaging needs improvement'],
        ordering: ['We can help you step by step with your next order.', 'I found it hard to order on the website'],
        again: ['We would like to know why, and to find a solution with you.', 'I would like to explain what I did not like'],
      },
      wrongText: 'Please open the link from the message as it is, or contact us on WhatsApp.',
      offline: 'Could not connect. Check your internet and try again.', busy: 'Too many attempts. Please wait a minute and try again.', failed: 'Your rating was not sent. Please try again.', retry: 'Try again',
      bad: ['What went wrong?', { attitude: 'The way we were treated', rushed: 'The delivery was rushed', money: 'A problem with the amount or change', parcel: 'The state of the parcel', other: 'Something else' }],
      good: ['What did you like?', { respectful: 'Respectful and helpful', punctual: 'On time', clear_contact: 'Contacted us before arriving', parcel_care: 'Took care of the order' }],
      q: {
        overall: ['How was your experience with Solita overall?'],
        courier: ['How did the courier treat you?'],
        called: ['Did the courier call before arriving?', { yes: 'Yes', no: 'No' }],
        onTime: ['Did the order arrive at the agreed time?', { yes: 'Yes', late: 'A little late', very_late: 'Very late' }],
        shoe: ['How did the shoe compare with its photos on the website?', { better: 'Better than the photos', same: 'Same as the photos', worse: 'Below expectations' }],
        size: ['How was the size?', { fit: 'Right', small: 'Smaller than expected', large: 'Larger than expected' }],
        packaging: ['How was the packaging?', { excellent: 'Excellent', good: 'Good', poor: 'Needs improvement' }],
        ordering: ['How was ordering on the website?', { easy: 'Easy', ok: 'Acceptable', hard: 'Difficult' }],
        again: ['Would you buy from Solita again?', { yes: 'Yes', maybe: 'Maybe', no: 'No' }],
      },
      last: 'Any other note or suggestion?', lastHint: 'Write your note here (optional)',
    },
  };

  const root = document.getElementById('rate');
  const key = location.pathname.split('/').filter(Boolean).pop() || '';
  const state = { lang: 'ar', view: 'loading', order: null, answers: {}, reasons: new Set(), notes: {}, last: '', missing: '', error: '', sending: false };

  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids.filter((k) => k !== null && k !== undefined));
    return node;
  };
  const t = () => T[state.lang];

  async function call(path, body) {
    const res = await fetch(`/api/public/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    return { status: res.status, ok: res.ok && Boolean(data), data };
  }

  const questions = () => Object.keys(T.ar.q).filter((q) => (['courier', 'called'].includes(q) ? state.order.courier : ['shoe', 'size'].includes(q) ? state.order.shoe : true));
  const side = () => (state.answers.courier <= 2 ? 'bad' : 'good');

  /**
   * What we can really offer for an answer that points at a problem: the text
   * (T.help) and the buttons. The exchange button follows the shop's own
   * periods, which the server counts (`order.help`).
   */
  function helpFor(q) {
    const a = state.answers;
    const has = (r) => state.reasons.has(r);
    const { sizeOpen, defectOpen } = state.order.help;
    const back = (key) => (defectOpen ? [key, 'exchange', 'complaint', 'wa'] : ['product', 'complaint', 'wa']);
    if (q === 'overall') return a.overall <= 2 ? [['overall', 'complaint', 'wa']] : [];
    if (q === 'courier') {
      if (!(a.courier <= 2)) return [];
      const found = [has('money') && ['money', 'complaint', 'wa'], has('parcel') && back('parcel')].filter(Boolean);
      return !found.length || ['attitude', 'rushed', 'other'].some(has) ? [['courier', 'complaint', 'wa'], ...found] : found;
    }
    const rules = {
      called: { no: ['called'] },
      onTime: { late: ['onTime', 'complaint', 'wa'], very_late: ['onTime', 'complaint', 'wa'] },
      shoe: { worse: back('shoe') },
      size: { small: sizeOpen ? ['size', 'exchange', 'sizes'] : ['sizeLate', 'sizes', 'wa'] },
      packaging: { poor: ['packaging', 'complaint', 'wa'] },
      ordering: { hard: ['ordering', 'complaint', 'wa'] },
      again: { no: ['again', 'complaint', 'wa'] },
    };
    rules.size.large = rules.size.small;
    const rule = rules[q]?.[a[q]];
    return rule ? [rule] : [];
  }

  /** The buttons open in a new tab, so nothing he answered here is lost. `about` = the help keys they stand for. */
  function helpButtons(kinds, about) {
    const { store, whatsapp, complaint } = state.order.help;
    const topics = about.map((key) => t().help[key][1]);
    const href = { exchange: `${store}/pages/exchange`, sizes: `${store}/pages/size-guide`, complaint: complaint && `${complaint}#type=${COMPLAINT[about.find((key) => COMPLAINT[key])]}&order=${state.order.number}`, wa: `${whatsapp}?text=${encodeURIComponent(t().waText(state.order.number, topics))}` };
    return el('div', { className: 'help__go' }, ...kinds.filter((k) => href[k]).map((k) => el('a', { href: href[k], target: '_blank', rel: 'noopener', className: k === 'wa' ? 'wa' : '', textContent: t().go[k] })));
  }

  function helpBox([key, ...kinds]) {
    const box = el('div', { className: 'help' }, el('p', { textContent: t().help[key][0] }), kinds.length ? helpButtons(kinds, [key]) : null);
    box.setAttribute('role', 'status');
    return box;
  }

  /** After sending: every button once, and one WhatsApp message with all he complained about. */
  function helpAfter() {
    const found = questions().flatMap(helpFor).filter(([, ...kinds]) => kinds.length);
    if (!found.length) return null;
    const kinds = ['exchange', 'sizes', 'complaint', 'wa'].filter((k) => found.some((f) => f.includes(k)));
    return el('div', { className: 'help' }, el('p', { textContent: t().helpTitle }), helpButtons(kinds, found.filter((f) => f.includes('wa')).map(([key]) => key)));
  }

  /** One button of a group; `aria-pressed` tells a screen reader what is chosen. */
  function option(id, text, on, pick, label) {
    const b = el('button', { type: 'button', id, textContent: text, className: on ? 'on' : '', onclick: pick });
    b.setAttribute('aria-pressed', String(Boolean(on)));
    if (label) b.setAttribute('aria-label', label);
    return b;
  }

  function choose(q, value) {
    if (q === 'courier' && state.answers.courier && (value <= 2) !== (state.answers.courier <= 2)) state.reasons.clear();
    state.answers[q] = value;
    if (state.missing === q) Object.assign(state, { missing: '', error: '' });
    draw();
  }

  function noteBox(label, hint, value, max, save, big) {
    const box = el('textarea', { value, maxLength: max, placeholder: hint, rows: big ? 3 : 1, className: big ? 'big' : '', oninput: (e) => save(e.target.value) });
    box.setAttribute('aria-label', label);
    return box;
  }

  function questionCard(q, i) {
    const [title, choices] = t().q[q];
    const picked = state.answers[q];
    const answers = choices
      ? el('div', { className: 'chips' }, ...Object.entries(choices).map(([v, label]) => option(`${q}-${v}`, label, picked === v, () => choose(q, v))))
      : el('div', { className: 'stars' }, ...[1, 2, 3, 4, 5].map((n) => option(`${q}-${n}`, '★', n <= picked, () => choose(q, n), t().star(n))));
    const card = el('fieldset', { id: `q-${q}`, className: state.missing === q ? 'miss' : '' }, el('legend', { textContent: `${i + 1}. ${title}` }), answers);
    if (q === 'courier' && picked) {
      const [why, reasons] = t()[side()];
      card.append(
        el('p', { className: 'why' }, `${why} `, el('small', { textContent: t().optional })),
        el('div', { className: 'chips' }, ...Object.entries(reasons).map(([r, label]) => option(`reason-${r}`, label, state.reasons.has(r), () => { if (!state.reasons.delete(r)) state.reasons.add(r); draw(); }))),
      );
    }
    card.append(...helpFor(q).map(helpBox), noteBox(t().noteFor(title), t().note, state.notes[q] || '', 300, (v) => { state.notes[q] = v; }));
    return card;
  }

  async function send() {
    const list = questions();
    const missing = list.find((q) => !state.answers[q]);
    if (missing) {
      Object.assign(state, { missing, error: t().need(list.indexOf(missing) + 1) });
      draw();
      document.getElementById(`q-${missing}`).scrollIntoView({ block: 'center' });
      return;
    }
    Object.assign(state, { sending: true, error: '', missing: '' });
    draw();
    try {
      const notes = Object.fromEntries(list.filter((q) => (state.notes[q] || '').trim()).map((q) => [q, state.notes[q].trim()]));
      const res = await call('rating', { key, lang: state.lang, ...state.answers, courierReasons: [...state.reasons], notes, note: state.last.trim() });
      if (res.ok) state.view = 'thanks';
      else if (res.status === 409) state.view = 'already';
      else if (res.status === 404) state.view = 'wrong';
      else state.error = res.status === 429 ? t().busy : t().failed;
    } catch {
      state.error = t().offline;
    }
    state.sending = false;
    draw();
    if (state.view !== 'form') scrollTo(0, 0);
  }

  const message = (title, text, ...more) => el('div', { className: 'in done' }, el('h1', { textContent: title }), el('p', { textContent: text }), ...more);

  const views = {
    loading: () => el('div', { className: 'in done' }, el('p', { textContent: t().loading })),
    wrong: () => message(t().wrong, t().wrongText),
    offline: () => message(t().title, t().offline, el('button', { type: 'button', className: 'go', textContent: t().retry, onclick: open })),
    already: () => message(t().thanks, t().already),
    thanks: () => message(t().thanks, t().sent, helpAfter()),
    form: () => {
      const list = questions();
      const error = el('p', { className: 'err', textContent: state.error });
      error.setAttribute('role', 'alert');
      return el('div', { className: 'in' },
        el('h1', { textContent: t().title }),
        el('p', { className: 'lead', textContent: t().lead(state.order.number) }),
        ...list.map(questionCard),
        el('fieldset', {}, el('legend', { textContent: `${list.length + 1}. ${t().last}` }), noteBox(t().last, t().lastHint, state.last, 500, (v) => { state.last = v; }, true)),
        el('button', { type: 'button', id: 'send', className: 'go', disabled: state.sending, textContent: state.sending ? t().sending : t().send, onclick: send }),
        error);
    },
  };

  /** Rebuild the page; what the customer typed is in `state`, and the focus goes back where it was. */
  function draw() {
    const focused = document.activeElement?.id;
    document.documentElement.lang = state.lang;
    document.documentElement.dir = t().dir;
    document.title = t().page;
    const language = el('button', { type: 'button', id: 'lang', textContent: t().other, lang: state.lang === 'ar' ? 'en' : 'ar', onclick: () => { state.lang = state.lang === 'ar' ? 'en' : 'ar'; if (state.missing) state.error = t().need(questions().indexOf(state.missing) + 1); else state.error = ''; draw(); } });
    root.replaceChildren(el('div', { className: 'bar' }, el('div', {}, el('span', { textContent: 'SOLITA' }), language)), views[state.view]());
    if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  }

  async function open() {
    state.view = 'loading';
    draw();
    try {
      const res = await call('rating/open', { key });
      if (res.ok) Object.assign(state, { order: res.data, view: res.data.done ? 'already' : 'form' });
      else state.view = res.status === 404 || res.status === 400 ? 'wrong' : 'offline';
    } catch {
      state.view = 'offline';
    }
    draw();
  }

  open();
})();
