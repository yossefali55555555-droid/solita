/* Solita — exchange and return requests (/pages/exchange), feature 2-4.
   Separate file: removing its <script> line from the head code turns all of it off, the button under
   a delivered order included. The two header links are pages of the store and are hidden from its dashboard.
   The customer proves the order (number + phone, or the tracking link's id after «#o=»), then picks the
   shoes, the reason, the new shoe and photos. All money comes from the server; nothing is worked out here. */
(function () {
  if (window.__solExchange) return; window.__solExchange = 1;
  var PAGE = window.SOL_XCH_PAGE || '/pages/exchange';
  var API = window.SOL_XCH_API || 'https://solita-ashy.vercel.app/api/public/exchange';
  var WA = 'https://wa.me/@solita.917';
  var UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  var MAX_SIDE = 1280, MAX_BYTES = 400 * 1024;

  /* ---------------- texts ---------------- */
  var T = {
    ar: {
      title: 'الاستبدال والاسترجاع', intro: 'أدخل رقم طلبك ورقم الهاتف المسجّل فيه لتبدأ أو لتتابع طلبًا سابقًا.',
      number: 'رقم الطلب', numberHint: 'تجده في رسالة تأكيد الطلب', phone: 'رقم الهاتف', find: 'متابعة', finding: 'جارٍ البحث…',
      order: 'الطلب رقم', change: 'طلب آخر', history: 'طلبات الاستبدال والاسترجاع', start: 'طلب جديد',
      kind: 'ماذا تريد؟', exchange: 'استبدال', exchangeSub: 'تستلم حذاءً آخر وتسلّم الحالي', ret: 'استرجاع', retSub: 'تسلّم الحذاء ويعود إليك المبلغ',
      reason: 'ما السبب؟', reasons: { size: 'المقاس غير مناسب', defect: 'عيب في المنتج', wrong_item: 'وصلني منتج مختلف', changed_mind: 'غيّرت رأيي', other: 'سبب آخر' },
      free: 'التوصيل مجاني', paid: function (v) { return 'يتم دفع قيمة التوصيل: ' + v; }, within: function (n) { return 'خلال ' + n + ' يومًا من الاستلام'; }, late: 'انتهت المدة',
      care: 'منتجات العناية (الفوم والسبراي) لا تُستبدل ولا تُسترجع، إلا إذا وصلت وبها عيب، وخلال 14 يومًا من الاستلام.', careSame: 'تستلم المنتج نفسه جديدًا.', careNo: 'لا ينطبق على منتجات العناية', which: 'أي منتج؟', size: 'مقاس', newShoe: 'اختر الحذاء الجديد', instead: 'بدلًا من', same: 'الموديل نفسه، بدون فرق سعر', sizes: 'المقاس', soldOut: 'نفد', changePick: 'تغيير',
      photos: 'الصور', photoSole: 'يُشترط أن يكون الحذاء غير مستخدم خارج المنزل. أضف صورة واضحة لنعله.', photoProblem: 'أضف صورة توضّح المشكلة.', photoMax: function (n) { return 'حتى ' + n + ' صور'; }, add: 'إضافة صورة', uploading: 'جارٍ الرفع…', remove: 'حذف الصورة',
      email: 'البريد الإلكتروني', emailHint: 'سنرسل إليك الرد عليه', contact: 'رقم واتساب', contactHint: 'سنتابع معك طلبك عبر واتساب على هذا الرقم', note: 'ملاحظة (اختياري)', noteMust: 'اكتب السبب',
      summary: 'ملخص المبلغ', calc: 'جارٍ حساب المبلغ…', diff: 'فرق السعر', fee: 'قيمة التوصيل', feeFree: 'مجاني', value: 'قيمة الأحذية', ship: 'شحن الطلب الأصلي',
      pay: 'تدفع للمندوب', get: 'يسلّمك المندوب نقدًا', transfer: 'نحوّل إليك', transferNote: 'بعد استلام الحذاء ومعاينته، خلال 7 أيام عمل', zero: 'لا يوجد أي مبلغ مطلوب',
      send: 'إرسال الطلب', sending: 'جارٍ الإرسال…', missing: { kind: 'اختر استبدالًا أو استرجاعًا', reason: 'اختر السبب', shoe: 'اختر الحذاء', fresh: 'اختر الحذاء الجديد ومقاسه', photo: 'أضف صورة واحدة على الأقل', email: 'اكتب بريدًا إلكترونيًا صحيحًا', contact: 'اكتب رقم واتساب صحيحًا', note: 'اكتب السبب', plan: 'انتظر حساب المبلغ' },
      sentTitle: 'وصلنا طلبك', sentText: 'سيراجعه فريقنا ونتابع معك عبر واتساب، ونرسل الرد إلى بريدك الإلكتروني أيضًا. يمكنك متابعته من هذه الصفحة في أي وقت.', sentTo: 'رقم المتابعة',
      help: 'تحتاج إلى مساعدة؟', wa: 'تواصل معنا عبر واتساب', why: 'السبب', retry: 'إعادة المحاولة', net: 'تعذّر الاتصال. تحقّق من الإنترنت ثم حاول مرة أخرى.', badPhoto: 'تعذّر قراءة هذه الصورة. اختر صورة أخرى.', check: 'يُرجى مراجعة البيانات المدخلة.', noPhotos: 'إضافة الصور متوقفة مؤقتًا، لذلك يُرجى إرسال طلبك عبر واتساب.',
      stages: { pending: 'قيد المراجعة', approved: 'تمت الموافقة، وسيتواصل معك المندوب', rejected: 'تعذّر قبول الطلب', on_the_way: 'المندوب في الطريق إليك', visited: 'تمت الزيارة وجارٍ تأكيدها', checking: 'جارٍ استلام الحذاء ومعاينته', refund_due: 'جارٍ تحويل المبلغ إليك', refund_refused: 'اكتملت المعاينة، ولا يوجد مبلغ مسترد', done: 'اكتمل', refused: 'لم يكتمل عند الزيارة', cancelled: 'أُلغي' }
    },
    en: {
      title: 'Exchanges & returns', intro: 'Enter your order number and the phone number on it to start a request or follow an earlier one.',
      number: 'Order number', numberHint: 'You will find it in your confirmation message', phone: 'Phone number', find: 'Continue', finding: 'Looking it up…',
      order: 'Order', change: 'Another order', history: 'Your requests', start: 'New request',
      kind: 'What would you like?', exchange: 'Exchange', exchangeSub: 'Get another shoe and hand over this one', ret: 'Return', retSub: 'Hand over the shoe and get your money back',
      reason: 'What is the reason?', reasons: { size: 'The size does not fit', defect: 'The shoe has a defect', wrong_item: 'I received a different item', changed_mind: 'I changed my mind', other: 'Another reason' },
      free: 'Free delivery', paid: function (v) { return 'A delivery fee applies: ' + v; }, within: function (n) { return 'within ' + n + ' days of delivery'; }, late: 'Period ended',
      care: 'Shoe-care products (foam and spray) cannot be exchanged or returned, unless they arrive with a defect, within 14 days of delivery.', careSame: 'You receive a new one of the same product.', careNo: 'Does not apply to shoe-care products', which: 'Which item?', size: 'Size', newShoe: 'Choose the new shoe', instead: 'Instead of', same: 'Same model, no price difference', sizes: 'Size', soldOut: 'Sold out', changePick: 'Change',
      photos: 'Photos', photoSole: 'The shoe must not have been worn outside. Add a clear photo of the sole.', photoProblem: 'Add a photo that shows the problem.', photoMax: function (n) { return 'Up to ' + n + ' photos'; }, add: 'Add a photo', uploading: 'Uploading…', remove: 'Remove photo',
      email: 'Email', emailHint: 'We will send our answer here', contact: 'WhatsApp number', contactHint: 'We will follow up with you on WhatsApp at this number', note: 'Note (optional)', noteMust: 'Tell us the reason',
      summary: 'What it costs', calc: 'Working out the amount…', diff: 'Price difference', fee: 'Delivery', feeFree: 'Free', value: 'Value of the shoes', ship: 'Original shipping',
      pay: 'You pay the courier', get: 'The courier gives you in cash', transfer: 'We transfer to you', transferNote: 'After we receive and check the shoe, within 7 working days', zero: 'Nothing to pay',
      send: 'Send request', sending: 'Sending…', missing: { kind: 'Choose an exchange or a return', reason: 'Choose the reason', shoe: 'Choose the shoe', fresh: 'Choose the new shoe and its size', photo: 'Add at least one photo', email: 'Enter a valid email', contact: 'Enter a valid WhatsApp number', note: 'Tell us the reason', plan: 'Wait for the amount' },
      sentTitle: 'We received your request', sentText: 'Our team will review it and follow up with you on WhatsApp, and email you the answer too. You can follow it on this page at any time.', sentTo: 'Follow-up number',
      help: 'Need help?', wa: 'Chat with us on WhatsApp', why: 'Reason', retry: 'Try again', net: 'Could not connect. Check your internet and try again.', badPhoto: 'This photo could not be read. Choose another one.', check: 'Please check what you entered.', noPhotos: 'Photos cannot be added right now, so please send your request on WhatsApp.',
      stages: { pending: 'Under review', approved: 'Approved, the courier will contact you', rejected: 'Not accepted', on_the_way: 'The courier is on the way', visited: 'Visit done, being confirmed', checking: 'We are receiving and checking the shoe', refund_due: 'Your transfer is on its way', refund_refused: 'Checked, no refund due', done: 'Completed', refused: 'Not completed at the visit', cancelled: 'Cancelled' },
      errors: {
        NOT_FOUND: 'We found no order with these details. Check the order number and the phone number on it.', TRY_LATER: 'Too many tries. Try again in an hour or contact us on WhatsApp.', RATE_LIMITED: 'Too many tries. Wait a minute and try again.', PASS_EXPIRED: 'This page timed out. Enter your order number again.',
        NOT_DELIVERED: 'You can ask for an exchange or a return once the delivery is recorded.', EXCHANGE_OPEN: 'An exchange or a return is already in progress for this order.', REQUEST_PENDING: 'We already have your request and are reviewing it.', TOO_MANY_REQUESTS: 'This order reached the maximum number of requests. Contact us on WhatsApp.',
        WINDOW_PASSED: 'The period for this reason has ended.', NOTHING_HELD: 'There are no shoes to exchange or return in this order.', UNIT_NOT_HELD: 'This item cannot be exchanged or returned.', CARE_DEFECT_ONLY: 'Shoe-care products cannot be exchanged or returned, unless they arrive with a defect or a different item arrives.', PRODUCT_NOT_FOUND: 'The new item or size is no longer available.', OUT_OF_STOCK: 'This size just sold out. Choose another size or shoe.',
        CATALOG_UNAVAILABLE: 'The products could not be loaded. Try again in a minute.', IMAGES_UNAVAILABLE: 'Photos cannot be uploaded now. Try later or contact us on WhatsApp.', PHOTO_INVALID: 'This photo was not accepted. Add another one.', PHOTO_LIMIT: 'You reached the maximum number of photos for this order.', AMOUNT_CHANGED: 'The amount changed. Check it and send again.', NOT_POSSIBLE: 'This could not be done. Check your choices or contact us.'
      }
    }
  };
  var lang = function () { try { return (window.__solLang ? window.__solLang() : document.documentElement.lang) === 'en' ? 'en' : 'ar'; } catch (e) { return 'ar'; } };
  var t = function () { return T[lang()]; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  var egp = function (minor) { return (Math.abs(minor || 0) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) + (lang() === 'en' ? ' EGP' : ' ج.م'); };
  var FREE = ['size', 'defect', 'wrong_item'], REASONS = ['size', 'defect', 'wrong_item', 'changed_mind', 'other'];
  var shoe = function (s) { return esc(s.name) + (s.size ? ' <span class="xc-dim">' + t().size + ' ' + esc(s.size) + '</span>' : ''); };

  /* ---------------- server ---------------- */
  function call(path, body, headers) {
    var ctl = window.AbortController ? new AbortController() : null, tm = ctl && setTimeout(function () { ctl.abort(); }, 25000);
    var raw = body && typeof Blob !== 'undefined' && body instanceof Blob;
    return fetch(API + '/' + path, {
      method: body ? 'POST' : 'GET', credentials: 'omit', signal: ctl ? ctl.signal : undefined,
      headers: Object.assign(body ? { 'Content-Type': raw ? body.type : 'application/json' } : {}, headers || {}), body: body ? (raw ? body : JSON.stringify(body)) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        clearTimeout(tm);
        if (r.ok && j.ok) return j;
        var e = j.error || {};
        throw { code: e.code || 'SERVER', details: e.details, text: e.code === 'VALIDATION_ERROR' ? 'check' : null, message: e.message };
      });
    }, function () { clearTimeout(tm); throw { code: 'NETWORK', text: 'net' }; });
  }
  function errText(e) {
    if (e.text) return t()[e.text];
    if (lang() === 'en') return T.en.errors[e.code] || T.en.errors.NOT_POSSIBLE;
    return e.message || t().net;
  }

  /* ---------------- state ---------------- */
  var root = null, S;
  function reset(keep) {
    S = { view: 'find', number: (keep && keep.number) || '', phone: (keep && keep.phone) || '', busy: '', error: (keep && keep.error) || '', data: null, products: null, productsError: false };
    clearForm();
  }
  function clearForm() { S.kind = ''; S.reason = ''; S.picks = {}; S.photos = []; S.email = S.email || ''; S.contact = S.contact || S.phone; S.note = ''; S.plan = null; S.planKey = ''; S.planError = ''; S.formError = ''; S.askLater = 0; }

  var units = function () { return S.data ? S.data.order.units : []; };
  var allowed = function (u, reason) { return !reason || u.days <= (u.windows || S.data.order.windows)[reason]; };
  /* foam and spray: only for a defect or a wrong item, so they are not even listed for the other reasons */
  var fits = function (u, reason) { return !u.windows || u.windows[reason] > 0; };
  var productOf = function (id) { return (S.products || []).filter(function (p) { return p.id === id; })[0]; };
  function pairs() {
    var refs = Object.keys(S.picks);
    if (!S.kind || !S.reason || !refs.length) return null;
    var out = [];
    for (var i = 0; i < refs.length; i++) {
      if (S.kind === 'return') { out.push({ ref: refs[i] }); continue; }
      var k = S.picks[refs[i]], p = productOf(k.productId);
      if (k.care) { out.push({ ref: refs[i], productId: k.productId }); continue; }
      if (!p || (p.sizes.length && !k.variantId)) return null;
      out.push(k.variantId ? { ref: refs[i], productId: k.productId, variantId: k.variantId } : { ref: refs[i], productId: k.productId });
    }
    return out;
  }
  function missing() {
    var m = t().missing;
    if (!S.kind) return m.kind;
    if (!S.reason) return m.reason;
    if (!Object.keys(S.picks).length) return m.shoe;
    if (!pairs()) return m.fresh;
    if (!S.photos.some(function (p) { return p.id; })) return m.photo;
    if (S.photos.some(function (p) { return !p.id; })) return t().uploading;
    if (S.reason === 'other' && S.note.trim().length < 3) return m.note;
    if (!/^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]{2,}$/.test(S.email.trim())) return m.email;
    if (!/^(\+?20|0020)?0?1[0125]\d{8}$/.test(ascii(S.contact))) return m.contact;
    if (!S.plan) return S.planError || m.plan;
    return '';
  }

  /* Arabic and Persian digits are typed on many phones */
  var ascii = function (v) { return String(v).replace(/[٠-٩]/g, function (c) { return c.charCodeAt(0) - 1632; }).replace(/[۰-۹]/g, function (c) { return c.charCodeAt(0) - 1776; }).replace(/[\s()-]/g, ''); };

  /* ---------------- actions ---------------- */
  function find(body) {
    S.busy = 'find'; S.error = ''; draw();
    call('lookup', body).then(function (j) {
      S.busy = ''; S.data = j; S.view = 'order'; clearForm();
      if (j.order.units.length === 1) S.picks[j.order.units[0].ref] = firstPick(j.order.units[0].ref);
      draw(); top();
      if (j.canRequest) loadProducts();
    }, function (e) { S.busy = ''; S.view = 'find'; S.error = errText(e); draw(); });
  }
  function loadProducts() {
    S.productsError = false;
    call('products').then(function (j) {
      S.products = j.products;
      Object.keys(S.picks).forEach(function (ref) { S.picks[ref] = firstPick(ref); });
      draw(); plan();
    }, function () { S.productsError = true; draw(); });
  }
  /* the same model is ready to pick a size in, when it is still on the site */
  function firstPick(ref) {
    var u = units().filter(function (x) { return x.ref === ref; })[0], p = u && productOf(u.productId);
    if (u && u.care) return { productId: u.productId, care: true };
    return p && p.available ? { productId: p.id, variantId: '' } : {};
  }
  var planN = 0;
  function plan() {
    var list = pairs(), key = list ? JSON.stringify([S.kind, S.reason, list]) : '';
    if (key === S.planKey && (S.plan || !key)) return;
    /* never an old number: the amount disappears the moment the choice changes */
    S.planKey = key; S.plan = null; S.planError = ''; var n = ++planN;
    draw();
    if (!key) return;
    call('plan', { pass: S.data.pass, kind: S.kind, reason: S.reason, pairs: list }).then(function (j) { if (n === planN) { S.plan = j.plan; draw(); } }, function (e) {
      if (n !== planN) return;
      if (e.code === 'PASS_EXPIRED') return expired(e);
      S.planError = errText(e); draw();
    });
  }
  function expired(e) { reset({ number: S.number, phone: S.phone, error: errText(e) }); draw(); top(); }

  function shrink(file) {
    return new Promise(function (ok, no) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onerror = function () { URL.revokeObjectURL(url); no({ text: 'badPhoto' }); };
      img.onload = function () {
        URL.revokeObjectURL(url);
        var k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); /* also drops the location data a phone writes in the file */
        /* Safari cannot make WebP: it answers with a PNG, so JPEG is next */
        var tries = [['image/webp', .8], ['image/webp', .55], ['image/jpeg', .8], ['image/jpeg', .6], ['image/jpeg', .4]];
        (function next() {
          var q = tries.shift(); if (!q) return no({ text: 'badPhoto' });
          c.toBlob(function (b) { if (b && b.type === q[0] && b.size <= MAX_BYTES) ok(b); else next(); }, q[0], q[1]);
        })();
      };
      img.src = url;
    });
  }
  function addPhotos(files) {
    var max = S.data.photos.max;
    [].slice.call(files, 0, max - S.photos.length).forEach(function (f) {
      var p = { id: '', src: '' }; S.photos.push(p); S.formError = '';
      shrink(f).then(function (blob) { p.src = URL.createObjectURL(blob); draw(); return call('photos', blob, { 'X-Exchange-Pass': S.data.pass }); }).then(function (j) { p.id = j.photo.id; draw(); }, function (e) {
        S.photos = S.photos.filter(function (x) { return x !== p; });
        if (e.code === 'PASS_EXPIRED') return expired(e);
        S.formError = errText(e); draw();
      });
    });
    draw();
  }
  function send() {
    var why = missing();
    if (why) { S.formError = why; return draw(); }
    if (S.busy) return;
    S.busy = 'send'; S.formError = ''; draw();
    call('requests', { pass: S.data.pass, kind: S.kind, reason: S.reason, pairs: pairs(), photos: S.photos.map(function (p) { return p.id; }), email: S.email.trim(), phone: ascii(S.contact), note: S.note.trim() || undefined, shown: { amount: S.plan.amount, refundAmount: S.plan.refundAmount } }).then(function () {
      S.busy = ''; S.view = 'sent'; draw(); top();
    }, function (e) {
      S.busy = '';
      if (e.code === 'PASS_EXPIRED') return expired(e);
      S.formError = errText(e);
      if (e.code === 'AMOUNT_CHANGED' && e.details) S.plan = e.details.plan;
      if (e.code === 'PHOTO_INVALID') S.photos = [];
      if (e.code === 'OUT_OF_STOCK' || e.code === 'PRODUCT_NOT_FOUND') { S.planKey = ''; loadProducts(); }
      draw();
    });
  }
  function top() { if (root) { var y = root.getBoundingClientRect().top + scrollY - 90; scrollTo({ top: Math.max(0, y), behavior: 'auto' }); } }

  /* ---------------- drawing ---------------- */
  var wa = function () { return '<p class="xc-help">' + t().help + ' <a href="' + WA + '" target="_blank" rel="noopener">' + t().wa + '</a></p>'; };
  var alertBox = function (s) { return s ? '<p class="xc-err" role="alert">' + esc(s) + '</p>' : ''; };

  function findView() {
    var x = t();
    return '<form class="xc-card xc-find" data-form="find"><p class="xc-intro">' + x.intro + '</p>' +
      '<label class="xc-f"><span>' + x.number + '</span><input data-k="number" inputmode="numeric" autocomplete="off" required maxlength="12" value="' + esc(S.number) + '"><small>' + x.numberHint + '</small></label>' +
      '<label class="xc-f"><span>' + x.phone + '</span><input data-k="phone" type="tel" dir="ltr" autocomplete="tel" required maxlength="20" placeholder="01xxxxxxxxx" value="' + esc(S.phone) + '"></label>' +
      alertBox(S.error) + '<button class="xc-go" ' + (S.busy ? 'disabled' : '') + '>' + (S.busy ? x.finding : x.find) + '</button></form>';
  }
  function moneyLine(h) {
    var x = t();
    if (['rejected', 'cancelled', 'refused', 'refund_refused'].indexOf(h.stage) >= 0) return '';
    if (h.refundAmount > 0) return x.transfer + ' <b>' + egp(h.refundAmount) + '</b>';
    if (h.amount > 0) return x.pay + ' <b>' + egp(h.amount) + '</b>';
    if (h.amount < 0) return x.get + ' <b>' + egp(h.amount) + '</b>';
    return '';
  }
  function historyView() {
    var x = t(), list = S.data.history;
    if (!list.length) return '';
    return '<section class="xc-card"><h2>' + x.history + '</h2>' + list.map(function (h) {
      var bad = ['rejected', 'cancelled', 'refused', 'refund_refused'].indexOf(h.stage) >= 0, m = moneyLine(h);
      return '<div class="xc-row"><div class="xc-row-top"><b>' + (h.kind === 'return' ? x.ret : x.exchange) + '</b><span class="xc-stage' + (bad ? ' bad' : h.stage === 'done' ? ' ok' : '') + '">' + x.stages[h.stage] + '</span></div>' +
        h.pairs.map(function (p) { return '<p>' + shoe(p.old) + (p.fresh ? ' <span class="xc-arrow" aria-hidden="true">←</span> ' + shoe(p.fresh) : '') + '</p>'; }).join('') +
        (h.rejectionReason ? '<p class="xc-why">' + x.why + ': ' + esc(h.rejectionReason) + '</p>' : '') + (m ? '<p>' + m + '</p>' : '') + '</div>';
    }).join('') + '</section>';
  }
  function option(name, value, on, off, title, sub) {
    return '<label class="xc-opt' + (on ? ' on' : '') + (off ? ' off' : '') + '"><input type="' + (name === 'unit' ? 'checkbox' : 'radio') + '" name="xc-' + name + '" data-set="' + name + '" value="' + esc(value) + '"' + (on ? ' checked' : '') + (off ? ' disabled' : '') + '><span><b>' + title + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span></label>';
  }
  function picker(u) {
    var x = t(), k = S.picks[u.ref] || {}, p = productOf(k.productId);
    var head = '<h3>' + x.newShoe + (Object.keys(S.picks).length > 1 ? ' <small>' + x.instead + ' ' + shoe(u) + '</small>' : '') + '</h3>';
    if (S.productsError) return '<div class="xc-pick">' + head + '<p class="xc-err">' + (lang() === 'en' ? T.en.errors.CATALOG_UNAVAILABLE : 'تعذّر تحميل المنتجات.') + ' <button type="button" class="xc-link" data-do="products">' + x.retry + '</button></p></div>';
    if (!S.products) return '<div class="xc-pick">' + head + '<div class="xc-grid">' + '<div class="xc-prod sk"></div><div class="xc-prod sk"></div><div class="xc-prod sk"></div>' + '</div></div>';
    if (!p) {
      var list = S.products.slice().sort(function (a, b) { return (b.id === u.productId) - (a.id === u.productId) || b.available - a.available; });
      return '<div class="xc-pick">' + head + '<div class="xc-grid">' + list.map(function (q) {
        return '<button type="button" class="xc-prod" data-prod="' + esc(q.id) + '" data-ref="' + u.ref + '"' + (q.available ? '' : ' disabled') + '>' + img(q) + '<b>' + esc(q.name) + '</b><small>' + (!q.available ? x.soldOut : q.id === u.productId ? x.same : egp(q.price)) + '</small></button>';
      }).join('') + '</div></div>';
    }
    return '<div class="xc-pick">' + head + '<div class="xc-chosen">' + img(p) + '<div><b>' + esc(p.name) + '</b><small>' + (p.id === u.productId ? x.same : egp(p.price)) + '</small><button type="button" class="xc-link" data-prod="" data-ref="' + u.ref + '">' + x.changePick + '</button></div></div>' +
      (p.sizes.length ? '<div class="xc-sizes" role="group" aria-label="' + x.sizes + '">' + p.sizes.map(function (s) {
        return '<button type="button" data-size="' + esc(s.variantId) + '" data-ref="' + u.ref + '" aria-pressed="' + (s.variantId === k.variantId) + '"' + (s.available ? '' : ' disabled title="' + x.soldOut + '"') + '>' + esc(s.size) + '</button>';
      }).join('') + '</div>' : '') + '</div>';
  }
  var img = function (p) { return p.image ? '<img src="' + esc(p.image) + '" alt="" loading="lazy">' : '<i class="xc-noimg" aria-hidden="true"></i>'; };

  function summary() {
    var x = t(), p = S.plan;
    if (!S.planKey) return '';
    if (S.planError) return alertBox(S.planError);
    if (!p) return '<div class="xc-sum"><p role="status">' + x.calc + '</p></div>';
    var rows = [];
    if (p.kind === 'exchange' && p.difference) rows.push([x.diff, (p.difference > 0 ? '+ ' : '− ') + egp(p.difference)]);
    if (p.kind === 'return') rows.push([x.value, egp(p.returnValue)]);
    if (p.shippingRefund > 0) rows.push([x.ship, '+ ' + egp(p.shippingRefund)]);
    rows.push([x.fee, p.fee > 0 ? (p.kind === 'return' ? '− ' : '+ ') + egp(p.fee) : x.feeFree]);
    var total = p.refundAmount > 0 ? [x.transfer, egp(p.refundAmount)] : p.amount > 0 ? [x.pay, egp(p.amount)] : p.amount < 0 ? [x.get, egp(p.amount)] : [x.zero, ''];
    return '<div class="xc-sum"><h3>' + x.summary + '</h3>' + rows.map(function (r) { return '<div><span>' + r[0] + '</span><span dir="auto">' + r[1] + '</span></div>'; }).join('') +
      '<div class="xc-total"><span>' + total[0] + '</span><b dir="auto">' + total[1] + '</b></div>' + (p.kind === 'return' && p.refundAmount > 0 ? '<small>' + x.transferNote + '</small>' : '') + '</div>';
  }
  function formView() {
    var x = t(), out = '<h2>' + x.start + '</h2>';
    if (!S.data.photos.available) return '<section class="xc-card">' + out + '<p>' + x.noPhotos + '</p><a class="xc-go" href="' + WA + '" target="_blank" rel="noopener">' + x.wa + '</a></section>';
    out += '<fieldset><legend>' + x.kind + '</legend><div class="xc-two">' + option('kind', 'exchange', S.kind === 'exchange', false, x.exchange, x.exchangeSub) + option('kind', 'return', S.kind === 'return', false, x.ret, x.retSub) + '</div></fieldset>';
    if (S.kind) out += '<fieldset><legend>' + x.reason + '</legend>' + REASONS.map(function (r) {
      var off = !units().some(function (u) { return allowed(u, r); });
      return option('reason', r, S.reason === r, off, x.reasons[r], off ? (units().some(function (u) { return fits(u, r); }) ? x.late : x.careNo) : (FREE.indexOf(r) >= 0 ? x.free : x.paid(egp(S.data.order.deliveryFee))) + ' · ' + x.within(S.data.order.windows[r]));
    }).join('') + '</fieldset>';
    if (S.kind && S.reason) {
      out += '<fieldset><legend>' + x.which + '</legend>' + units().filter(function (u) { return fits(u, S.reason); }).map(function (u) {
        var off = !allowed(u, S.reason), on = !off && !!S.picks[u.ref];
        return option('unit', u.ref, on, off, shoe(u), off ? x.late : egp(u.price)) + (on && S.kind === 'exchange' ? (u.care ? '<p class="xc-dim">' + x.careSame + '</p>' : picker(u)) : '');
      }).join('') + (units().some(function (u) { return !fits(u, S.reason); }) ? '<p class="xc-dim">' + x.care + '</p>' : '') + '</fieldset>';
    }
    if (pairs()) {
      var problem = S.reason === 'defect' || S.reason === 'wrong_item';
      out += '<fieldset><legend>' + x.photos + '</legend><p class="xc-dim">' + (problem ? x.photoProblem : x.photoSole) + ' ' + x.photoMax(S.data.photos.max) + '.</p><div class="xc-photos">' + S.photos.map(function (p, i) {
        return '<div class="xc-photo' + (p.id ? '' : ' up') + '">' + (p.src ? '<img src="' + esc(p.src) + '" alt="">' : '') + (p.id ? '<button type="button" data-del="' + i + '" aria-label="' + x.remove + '">×</button>' : '<span role="status">' + x.uploading + '</span>') + '</div>';
      }).join('') + (S.photos.length < S.data.photos.max ? '<label class="xc-add"><input type="file" accept="image/*" multiple data-files><span>+<small>' + x.add + '</small></span></label>' : '') + '</div></fieldset>' +
        '<label class="xc-f"><span>' + (S.reason === 'other' ? x.noteMust : x.note) + '</span><textarea data-k="note" rows="2" maxlength="500">' + esc(S.note) + '</textarea></label>' +
        '<label class="xc-f"><span>' + x.contact + '</span><input data-k="contact" type="tel" dir="ltr" autocomplete="tel" maxlength="20" placeholder="01xxxxxxxxx" value="' + esc(S.contact) + '"><small>' + x.contactHint + '</small></label>' +
        '<label class="xc-f"><span>' + x.email + '</span><input data-k="email" type="email" dir="ltr" autocomplete="email" maxlength="254" value="' + esc(S.email) + '"><small>' + x.emailHint + '</small></label>' + summary();
    }
    return '<form class="xc-card" data-form="send" novalidate>' + out + (pairs() ? alertBox(S.formError) + '<button class="xc-go"' + (S.busy ? ' disabled' : '') + '>' + (S.busy ? x.sending : x.send) + '</button>' : '') + '</form>';
  }
  function orderView() {
    var x = t(), d = S.data;
    var b = d.blocked, words = b && (lang() === 'en' ? T.en.errors[b.code] : b.message);
    return '<div class="xc-bar"><span>' + x.order + ' <b dir="ltr">#' + esc(d.order.number) + '</b></span><button type="button" class="xc-link" data-do="other">' + x.change + '</button></div>' +
      historyView() + (d.canRequest ? formView() : '<p class="xc-card xc-note">' + esc(words) + '</p>');
  }
  function sentView() {
    var x = t();
    return '<section class="xc-card xc-sent"><div class="xc-tick" aria-hidden="true">✓</div><h2 tabindex="-1" data-focus>' + x.sentTitle + '</h2><p>' + x.sentText + '</p><p class="xc-dim">' + x.order + ' <b dir="ltr">#' + esc(S.data.order.number) + '</b> · ' + x.sentTo + ' <b dir="ltr">' + esc(ascii(S.contact)) + '</b></p></section>';
  }
  function draw() {
    if (!root) return;
    /* keep the place of the keyboard: the same control is focused again after drawing */
    var a = document.activeElement, id = a && root.contains(a) ? ['data-k', 'data-set', 'data-size', 'data-prod', 'data-do'].filter(function (k) { return a.hasAttribute(k); })[0] : null;
    var sel = id ? '[' + id + '="' + (a.getAttribute(id) || '').replace(/["\\]/g, '\\$&') + '"]' + (id === 'data-set' ? '[value="' + a.value + '"]' : '') + (a.getAttribute('data-ref') ? '[data-ref="' + a.getAttribute('data-ref') + '"]' : '') : '';
    var pos = id === 'data-k' && a.type !== 'email' ? a.selectionStart : null, grid = root.querySelector('.xc-grid'), sc = grid ? grid.scrollTop : 0;
    root.dir = lang() === 'en' ? 'ltr' : 'rtl'; root.lang = lang();
    root.innerHTML = '<header class="xc-head"><h1>' + t().title + '</h1></header>' + (S.view === 'find' ? findView() : S.view === 'sent' ? sentView() : orderView()) + wa();
    if (sc && (grid = root.querySelector('.xc-grid'))) grid.scrollTop = sc;
    var f = root.querySelector('[data-focus]') || (sel && root.querySelector(sel));
    if (f) { f.focus({ preventScroll: true }); if (pos != null) try { f.setSelectionRange(pos, pos); } catch (e) { /* not a text field */ } }
  }

  /* ---------------- events (one listener each: the content is redrawn) ---------------- */
  function listen() {
    root.addEventListener('input', function (e) { var k = e.target.getAttribute('data-k'); if (k) S[k] = e.target.value; });
    root.addEventListener('change', function (e) {
      var el = e.target, set = el.getAttribute('data-set');
      if (el.hasAttribute('data-files')) return addPhotos(el.files);
      if (!set) return;
      S.formError = '';
      if (set === 'kind') S.kind = el.value;
      if (set === 'reason') { S.reason = el.value; Object.keys(S.picks).forEach(function (ref) { if (!allowed(units().filter(function (u) { return u.ref === ref; })[0], S.reason)) delete S.picks[ref]; }); }
      if (set === 'unit') { if (el.checked) S.picks[el.value] = firstPick(el.value); else delete S.picks[el.value]; }
      draw(); plan();
    });
    root.addEventListener('click', function (e) {
      var b = e.target.closest('button[type="button"]'); if (!b) return;
      var ref = b.getAttribute('data-ref');
      if (b.hasAttribute('data-prod')) S.picks[ref] = { productId: b.getAttribute('data-prod'), variantId: '' };
      else if (b.hasAttribute('data-size')) S.picks[ref].variantId = b.getAttribute('data-size');
      else if (b.hasAttribute('data-del')) { S.photos.splice(+b.getAttribute('data-del'), 1); return draw(); }
      else if (b.getAttribute('data-do') === 'products') { loadProducts(); return draw(); }
      else if (b.getAttribute('data-do') === 'other') { reset(); draw(); return top(); }
      S.formError = ''; draw(); plan();
    });
    root.addEventListener('submit', function (e) { e.preventDefault(); if (e.target.getAttribute('data-form') === 'find') find({ number: S.number, phone: S.phone }); else send(); });
  }

  /* ---------------- styles: the store's own tokens, with the brand colors as fallback ---------------- */
  var CSS = 'body.xc-on .sr-hero,body.xc-on .page_content,body.xc-on .max-w-prose,body.xc-on .app_container>div.relative.py-16{display:none!important}' +
    '#xc-root{--b:var(--sol-text,#1C1C1A);--m:var(--sol-muted,rgba(28,28,26,.68));--l:var(--sol-line,rgba(28,28,26,.14));--c:var(--sol-surface,#EDE7DB);--o:#4A5140;--ov:#F5F1E8;--bad:#9A4A30;max-width:640px;margin:0 auto;padding:28px 16px 64px;color:var(--b);font-family:"Thmanyah Sans",Tahoma,Arial,sans-serif;font-size:16px;line-height:1.7}' +
    'html[data-sol-theme="dark"] #xc-root{--o:#F5F1E8;--ov:#1C1C1A;--bad:#E0987C}' +
    '#xc-root *{box-sizing:border-box}#xc-root h1,#xc-root h2,#xc-root h3{margin:0;font-family:"Thmanyah Serif Display","Thmanyah Sans",Tahoma,serif;line-height:1.3;color:inherit}' +
    '.xc-head{margin-bottom:20px}#xc-root .xc-head h1{font-size:34px}#xc-root h2{font-size:22px;margin-bottom:16px}#xc-root h3{font-size:16px;font-family:inherit;font-weight:700}#xc-root h3 small{font-weight:400;color:var(--m)}' +
    '.xc-card{display:block;background:var(--c);border-radius:22px;padding:22px 20px;margin:0 0 16px}#xc-root p{margin:0 0 8px}.xc-intro{margin-bottom:18px!important}' +
    '.xc-f{display:block;margin:0 0 16px}.xc-f>span{display:block;font-weight:700;margin-bottom:6px}.xc-f small,.xc-dim,.xc-opt small,.xc-prod small,.xc-chosen small{color:var(--m);font-size:14px;font-weight:400}' +
    '#xc-root .xc-f input,#xc-root .xc-f textarea{width:100%;min-height:50px;padding:11px 14px;border:1px solid var(--l);border-radius:14px;background:var(--sol-bg,#F5F1E8);color:inherit;font:inherit;font-size:16px;text-align:start}' +
    '#xc-root .xc-f input[dir="ltr"]{text-align:left}' +
    '#xc-root :focus-visible{outline:2px solid var(--o);outline-offset:2px}' +
    '#xc-root .xc-go{display:flex;align-items:center;justify-content:center;width:100%;min-height:54px;border:0;border-radius:999px;background:var(--o);color:var(--ov);font:inherit;font-weight:700;font-size:17px;cursor:pointer;text-decoration:none;transition:transform .15s ease,opacity .15s ease}#xc-root .xc-go:active{transform:scale(.98)}#xc-root .xc-go:disabled{opacity:.6;cursor:default}' +
    '#xc-root .xc-link{border:0;background:none;padding:10px 0;color:inherit;font:inherit;font-size:15px;text-decoration:underline;text-underline-offset:4px;cursor:pointer}' +
    '#xc-root .xc-err{color:var(--bad);font-weight:700;margin:0 0 14px}.xc-help{text-align:center;color:var(--m)}.xc-help a{color:inherit;display:inline-block;padding:8px 0}' +
    '.xc-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}.xc-note{font-weight:700}' +
    '#xc-root fieldset{border:0;padding:0;margin:0 0 26px;min-width:0}#xc-root legend{padding:0;margin-bottom:10px;font-weight:700;font-size:17px}' +
    '.xc-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}.xc-opt{position:relative;display:flex;gap:12px;align-items:flex-start;padding:13px 14px;margin-bottom:8px;border-radius:16px;background:var(--sol-bg,#F5F1E8);box-shadow:inset 0 0 0 1px var(--l);cursor:pointer}.xc-two .xc-opt{margin:0}' +
    '.xc-opt.on{box-shadow:inset 0 0 0 2px var(--o)}.xc-opt.off{opacity:.5;cursor:not-allowed}.xc-opt input{flex:none;width:20px;height:20px;margin:4px 0 0;accent-color:var(--o)}.xc-opt>span{min-width:0}.xc-opt b{display:block}.xc-opt small{display:block}' +
    '.xc-pick{margin:4px 0 18px}.xc-pick h3{margin:10px 0!important}.xc-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;max-height:430px;overflow:auto;padding:2px;overscroll-behavior:contain}@media(max-width:480px){.xc-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}' +
    '#xc-root .xc-prod{display:flex;flex-direction:column;justify-content:flex-start;padding:0 0 10px;border:0;border-radius:16px;overflow:hidden;background:var(--sol-bg,#F5F1E8);box-shadow:inset 0 0 0 1px var(--l);color:inherit;font:inherit;text-align:start;cursor:pointer}#xc-root .xc-prod:disabled{opacity:.5;cursor:not-allowed}' +
    '.xc-prod img,.xc-noimg{display:block;width:100%;aspect-ratio:1;object-fit:cover;background:var(--l)}.xc-prod b,.xc-prod small{display:block;padding:0 10px}.xc-prod b{font-size:15px;line-height:1.4;margin-top:8px}.xc-prod.sk{height:200px;opacity:.6}' +
    '.xc-chosen{display:flex;gap:14px;align-items:center;margin-bottom:12px}.xc-chosen img,.xc-chosen .xc-noimg{width:92px;height:92px;border-radius:14px;flex:none}.xc-chosen b,.xc-chosen small{display:block}' +
    '.xc-sizes{display:flex;flex-wrap:wrap;gap:8px}#xc-root .xc-sizes button{min-width:52px;min-height:48px;border:0;border-radius:14px;background:var(--sol-bg,#F5F1E8);box-shadow:inset 0 0 0 1px var(--l);color:inherit;font:inherit;font-weight:700;cursor:pointer}#xc-root .xc-sizes button[aria-pressed="true"]{background:var(--o);color:var(--ov)}#xc-root .xc-sizes button:disabled{opacity:.4;text-decoration:line-through;cursor:not-allowed}' +
    '.xc-photos{display:flex;flex-wrap:wrap;gap:10px}.xc-photo,.xc-add{position:relative;width:104px;height:104px;border-radius:16px;overflow:hidden;background:var(--l)}.xc-photo img{width:100%;height:100%;object-fit:cover}.xc-photo.up img{opacity:.45}.xc-photo span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700}' +
    '#xc-root .xc-photo button{position:absolute;top:2px;inset-inline-end:2px;width:44px;height:44px;border:0;background:none;color:#fff;font-size:22px;line-height:1;cursor:pointer;text-shadow:0 0 6px #000,0 0 2px #000}' +
    '.xc-add{cursor:pointer;background:none;border:1.5px dashed var(--m)}.xc-add:focus-within{outline:2px solid var(--o);outline-offset:2px}.xc-add input{position:absolute;inset:0;opacity:0;cursor:pointer;font-size:0}.xc-add span{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;font-size:26px;line-height:1.1}.xc-add small{font-size:13px;margin-top:4px}' +
    '.xc-sum{margin:0 0 18px;padding:16px;border-radius:16px;background:var(--sol-bg,#F5F1E8)}.xc-sum>div{display:flex;justify-content:space-between;gap:12px;padding:5px 0}.xc-sum small{color:var(--m)}.xc-total{border-top:1px solid var(--l);margin-top:6px;padding-top:12px!important;font-weight:700}.xc-total b{font-size:20px;white-space:nowrap}' +
    '.xc-row{padding:14px 0;border-top:1px solid var(--l)}.xc-row:first-of-type{border:0;padding-top:0}.xc-row-top{display:flex;justify-content:space-between;gap:12px;margin-bottom:4px}.xc-stage{font-weight:700;color:var(--o);text-align:end}.xc-stage.bad{color:var(--bad)}.xc-why{font-weight:700}[dir="ltr"] .xc-arrow{display:inline-block;transform:scaleX(-1)}' +
    '.xc-sent{text-align:center;padding:36px 22px!important}.xc-tick{width:64px;height:64px;margin:0 auto 16px;border-radius:50%;background:var(--o);color:var(--ov);font-size:30px;line-height:64px}#xc-root .xc-sent h2:focus{outline:0}' +
    '.xc-ret{margin-top:14px;padding-top:6px;border-top:1px solid color-mix(in srgb,currentColor 16%,transparent);font-size:15px;line-height:1.7}.xc-ret summary{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer;font-weight:700;list-style:none}.xc-ret summary::-webkit-details-marker{display:none}.xc-ret summary:after{content:"";width:8px;height:8px;margin-inline-start:auto;margin-inline-end:4px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg);transition:transform .15s ease}.xc-ret[open] summary:after{transform:rotate(225deg)}.xc-ret svg{width:22px;height:22px;flex:none}.xc-ret ul{margin:0;padding:0 0 4px;list-style:none}.xc-ret li{margin:0 0 4px}.xc-ret a{display:inline-block;padding:8px 0;color:inherit;text-decoration:underline;text-underline-offset:4px}.l-blk .xc-care{margin:4px 0 12px;font-size:14px;font-weight:700}' +
    /* a page under «المزيد» is the current one: no highlight behind the bar, the link itself is bold */
    '.ab-nav:has(.ab-nav-more){overflow:visible!important}' + /* the bar scrolls sideways, which cut the open list off */
    '.ab-nav:has(.ab-nav-more-panel .sr-on) .sr-navpill{opacity:0!important}.ab-nav-more-panel .sr-on{color:inherit!important;font-weight:700}' +
    '.xc-ask{display:flex;align-items:center;justify-content:center;min-height:50px;margin:12px 0 20px;border-radius:999px;color:var(--sol-text,#1C1C1A);box-shadow:inset 0 0 0 1.5px currentColor;font-family:"Thmanyah Sans",Tahoma,Arial,sans-serif;font-size:16px;font-weight:700;text-decoration:none}' +
    '@media(prefers-reduced-motion:reduce){#xc-root *{transition:none!important}}';

  /* ---------------- product pages: what can be returned, said before buying ---------------- */
  var P = {
    ar: { head: 'استبدال واسترجاع خلال 14 يومًا', more: ['المقاس غير مناسب أو يوجد عيب: التوصيل مجاني.', 'أي سبب آخر: يتم دفع قيمة التوصيل (65 ج.م).', 'يُشترط أن يكون الحذاء غير مستخدم خارج المنزل.'], policy: 'سياسة الاستبدال والاسترجاع', care: 'الفوم والسبراي لا يُستبدلان ولا يُسترجعان، إلا إذا وصلا وبهما عيب.' },
    en: { head: 'Exchanges and returns within 14 days', more: ['Wrong size or a defect: delivery is free.', 'Any other reason: a delivery fee applies (EGP 65).', 'The shoe must not have been worn outside.'], policy: 'Exchange and return policy', care: 'Foam and spray cannot be exchanged or returned, unless they arrive with a defect.' }
  };
  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h12a4 4 0 0 1 0 8h-5"/><path d="M8 5L4 9l4 4"/></svg>';
  function labels() {
    var land = document.querySelector('.sol-land.on'); if (!land) return;
    var x = P[lang()], size = land.querySelector('#l-size'), add = land.querySelector('.l-add .l-sub'), old = land.querySelector('.xc-ret');
    if (old && old.lang !== lang()) { land.querySelectorAll('.xc-ret,.xc-care').forEach(function (n) { n.remove(); }); old = null; }
    css();
    if (size && !old) {
      var d = document.createElement('details'); d.className = 'xc-ret'; d.lang = lang();
      d.innerHTML = '<summary>' + ICON + '<span>' + x.head + '</span></summary><ul>' + x.more.map(function (s) { return '<li>' + s + '</li>'; }).join('') + '</ul><a href="/pages/refund-policy">' + x.policy + '</a>';
      size.appendChild(d);
    }
    if (add && !land.querySelector('.xc-care')) {
      var c = document.createElement('p'); c.className = 'xc-care'; c.textContent = x.care; add.insertAdjacentElement('afterend', c);
    }
  }

  /* ---------------- ways in: the header, the phone menu, and the delivered order's own tracking view ----------------
     The two header links are pages of the store itself (EasyOrders > الصفحات, shown in the header), so they do not
     depend on this file. Here: their English names, the owner's order, and «طلباتي» opening the orders panel. */
  var ORDERS = '/pages/my-orders';
  var N = { ar: { orders: 'طلباتي', page: 'الاستبدال والاسترجاع', ask: 'استبدال أو استرجاع' }, en: { orders: 'My orders', page: 'Exchanges & returns', ask: 'Exchange or return' } };
  var path = function (a) { return a.pathname.replace(/\/+$/, ''); };
  function name(a, text) { if (a.textContent !== text) a.textContent = text; }
  /* the owner's order («إعدادات الموقع» in the dashboard, read by the store's main file). A link he has not placed stays last.
     On a wide screen the theme rebuilds the bar from its own list (nav.__abOriginalItems): five items at most, the rest under
     «المزيد». So the order goes into that list, and a resize makes the theme build the bar again. */
  function sort(nav) {
    var cfg = window.__solCfgAll, want = cfg && cfg.headerTabs; if (!want || !want.length) return;
    var own = nav.__abOriginalItems, all = own || [].slice.call(nav.children);
    /* the theme counts our moving pill as an item, which would push the fifth link under «المزيد» */
    var items = own ? all.filter(function (n) { return !n.classList.contains('sr-navpill'); }) : all;
    var place = function (n) { if (n.tagName !== 'A') return -1; var i = want.indexOf(path(n)); return i < 0 ? want.length : i; };
    var next = items.map(function (n, i) { return [n, place(n), i]; }).sort(function (a, b) { return a[1] - b[1] || a[2] - b[2]; }).map(function (n) { return n[0]; });
    if (next.length === all.length && next.every(function (n, i) { return n === all[i]; })) return;
    if (own) { nav.__abOriginalItems = next; dispatchEvent(new Event('resize')); }
    else next.forEach(function (n) { nav.appendChild(n); });
  }
  addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a || a.origin !== location.origin || path(a) !== ORDERS || !window.solitaOpenOrders || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault(); e.stopPropagation(); window.solitaOpenOrders();
  }, true);
  var shown = false;
  function entries() {
    var x = N[lang()], here = location.pathname.replace(/\/+$/, '') === ORDERS;
    css();
    document.querySelectorAll('.ab-header .ab-nav,.ab-header .ab-header-mobile-strip-track').forEach(function (nav) {
      /* the page starts with no language set, which reads as English: names wait for the theme to finish the bar */
      if (document.querySelector('.ab-nav--ready')) nav.querySelectorAll('a').forEach(function (a) { if (path(a) === PAGE) name(a, x.page); else if (path(a) === ORDERS) name(a, x.orders); });
      sort(nav);
      /* «المزيد» links to '#', which the store's main file takes for the page the customer is on */
      nav.querySelectorAll('.ab-nav-more-trigger[href="#"]').forEach(function (m) { m.setAttribute('href', 'javascript:void 0'); m.classList.remove('sr-on'); });
    });
    if (!here) shown = false;
    else if (!shown && window.solitaOpenOrders) { shown = true; window.solitaOpenOrders(); }
    var menu = document.querySelector('.sol-mm .sol-mm-sec'), mine = menu && menu.querySelector('.xc-nav');
    if (mine && mine.lang !== lang()) { mine.remove(); mine = null; }
    var shop = menu && !mine && menu.querySelector('.sol-mm-shop:last-child');
    if (shop) { var c = shop.cloneNode(true); c.classList.add('xc-nav'); c.setAttribute('href', PAGE); (c.querySelector('span') || c).textContent = x.page; c.lang = lang(); menu.appendChild(c); }
    document.querySelectorAll('iframe.srt-frame').forEach(function (f) {
      var sr = null; try { sr = f.contentWindow.SR; } catch (e) { /* not ready */ }
      var old = f.nextSibling && f.nextSibling.className === 'xc-ask' ? f.nextSibling : null;
      if (!sr || sr.status !== 'delivered' || !UUID.test(sr.id) || (old && old.lang === lang())) return;
      if (old) old.remove();
      var a = document.createElement('a'); a.className = 'xc-ask'; a.textContent = x.ask; a.lang = lang(); a.href = PAGE + '#o=' + sr.id;
      f.insertAdjacentElement('afterend', a);
    });
  }

  /* ---------------- router (the store is a single-page app) ---------------- */
  function css() { if (!document.getElementById('xc-css')) { var st = document.createElement('style'); st.id = 'xc-css'; st.textContent = CSS; document.head.appendChild(st); } }
  function open() {
    css();
    var host = document.querySelector('.app_container>div.relative') || document.querySelector('main') || document.body;
    root = document.createElement('div'); root.id = 'xc-root';
    if (host === document.body) host.appendChild(root); else host.parentNode.insertBefore(root, host.nextSibling);
    document.body.classList.add('xc-on');
    if (!S) reset();
    listen(); draw();
    var id = /(^#|&)o=/.test(location.hash) && location.hash.match(UUID);
    if (id && S.view === 'find') find({ id: id[0].toLowerCase() });
  }
  var last = '';
  function tick() {
    var on = location.pathname.replace(/\/+$/, '') === PAGE;
    labels(); entries();
    if (!on) { if (root) { root.remove(); root = null; S = null; document.body.classList.remove('xc-on'); } return; }
    if (!root || !document.body.contains(root)) { last = lang(); return open(); }
    if (lang() !== last) { last = lang(); draw(); }
  }
  /* start only after the store's React app has hydrated (same rule as the size guide page) */
  var started = false, start = function () { if (started) return; started = true; setTimeout(function () { tick(); setInterval(tick, 400); }, 300); };
  (function wait() { if (window.next && window.next.router) return start(); if (!started) setTimeout(wait, 80); })();
  if (document.readyState === 'complete') start(); else addEventListener('load', start);
})();
