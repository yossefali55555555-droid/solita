/* Solita — complaints and suggestions (/pages/complaints), feature 4.
   Separate file: removing its <script> line from the head code turns all of it off. The header link is a page of
   the store itself (EasyOrders > الصفحات). Anyone may write; reading one again needs its number and the phone or
   email he left. «#n=ST-12345» fills in the number, «#type=courier&order=1234» starts a complaint (rating page),
   «#trial» shows the form while the page is still off (the server then accepts a test order only). */
(function () {
  if (window.__solComplaints) return; window.__solComplaints = 1;
  var PAGE = window.SOL_CMP_PAGE || '/pages/complaints';
  var API = window.SOL_CMP_API || 'https://solita-ashy.vercel.app/api/public/complaints';
  var WA = 'https://wa.me/@solita.917';
  var MAX_SIDE = 1280, MAX_BYTES = 400 * 1024;

  /* ---------------- texts ---------------- */
  var T = {
    ar: {
      title: 'الشكاوى والمقترحات', intro: 'رأيكم يصل إلينا مباشرةً، ونتابعه معكم حتى النهاية.', tabNew: 'تقديم جديد', tabTrack: 'متابعة سابقة',
      kind: 'ماذا تودّون أن ترسلوا؟', kinds: { complaint: ['شكوى', 'نرد عليكم خلال 48 ساعة'], idea: ['اقتراح', 'فكرة تحسّن تجربتكم معنا'] },
      type: { complaint: 'بخصوص ماذا؟', idea: 'اقتراحكم بخصوص ماذا؟' },
      types: { complaint: { product: 'المنتج', delivery: 'التوصيل', courier: 'تعامل المندوب', service: 'خدمة العملاء', payment: 'الدفع والمبلغ', exchange: 'الاستبدال والاسترجاع', site: 'الموقع', other: 'أخرى' }, idea: { site: 'شكل الموقع', product: 'منتج جديد', delivery: 'التوصيل', service: 'خدمة العملاء', other: 'أخرى' } },
      hints: { courier: 'لن يطّلع المندوب على شكواكم.', service: 'تصل هذه الشكوى إلى الإدارة مباشرةً.' },
      text: { complaint: 'ماذا حدث؟', idea: 'ما اقتراحكم؟' }, textHint: 'كلما كانت التفاصيل أوضح، كان الحل أسرع.',
      photos: 'صور (اختياري، حتى 3)', add: 'إضافة صورة', remove: 'حذف الصورة', preparing: 'لحظة…',
      order: 'رقم الطلب (إن وُجد)', orderHint: 'تجدونه في رسالة تأكيد الطلب', reach: 'كيف نتواصل معكم؟', reachHint: 'يكفي رقم الهاتف أو البريد الإلكتروني، ويمكنكم كتابة الاثنين. ستحتاجون إلى أحدهما لمتابعة رسالتكم.',
      phone: 'رقم الهاتف (واتساب)', email: 'البريد الإلكتروني', name: 'الاسم (اختياري)',
      privacy: 'نستخدم هذه البيانات لمتابعة رسالتكم والرد عليكم.', policy: 'سياسة الخصوصية', send: 'إرسال', sending: 'جارٍ الإرسال…',
      need: { kind: 'يُرجى اختيار شكوى أو اقتراح', type: 'يُرجى اختيار الموضوع', text: 'يُرجى كتابة التفاصيل', contact: 'يُرجى كتابة رقم هاتف مصري صحيح أو بريد إلكتروني', phone: 'رقم الهاتف غير صحيح', email: 'البريد الإلكتروني غير صحيح', order: 'رقم الطلب غير صحيح، ويمكنكم تركه فارغًا', photo: 'يُرجى الانتظار حتى تجهز الصورة', number: 'رقم الشكوى مكوّن من 5 أرقام، مثل ST-48271', stars: 'يُرجى اختيار عدد النجوم أو تخطي التقييم' },
      sentTitle: { complaint: 'وصلتنا شكواكم', idea: 'شكرًا على اقتراحكم' }, sentText: { complaint: 'سيراجعها فريقنا، ونرد عليكم خلال 48 ساعة.', idea: 'سيراجعه فريقنا، ونسعد بمشاركتكم.' },
      yourNumber: 'الرقم', keep: 'احتفظوا بهذا الرقم. يمكنكم المتابعة به من هذه الصفحة مع رقم الهاتف أو البريد الذي كتبتموه.', copy: 'نسخ الرقم', copied: 'تم النسخ', show: 'عرض التفاصيل',
      photoFail: function (n) { return n === 1 ? 'وصلت رسالتكم، لكن تعذّر رفع صورة واحدة.' : 'وصلت رسالتكم، لكن تعذّر رفع ' + n + ' صور.'; }, again: 'إعادة رفع الصور',
      trackIntro: 'أدخلوا الرقم ووسيلة التواصل التي تركتموها.', trackNumber: 'رقم الشكوى أو الاقتراح', contact: 'رقم الهاتف أو البريد الإلكتروني', find: 'متابعة', finding: 'جارٍ البحث…',
      words: { complaint: 'شكوى', idea: 'اقتراح' }, back: 'رقم آخر', refresh: 'تحديث',
      stages: { complaint: { received: 'تم الاستلام', reviewing: 'قيد المراجعة', waiting: 'بانتظار ردكم', solved: 'تم الحل', closed: 'مغلقة' }, idea: { received: 'تم الاستلام', closed: 'تمت المراجعة' } },
      us: 'فريق سوليتا', you: 'أنتم', taken: 'سجّلها فريقنا نيابةً عنكم.', withPhotos: function (n) { return n === 1 ? 'مرفق بها صورة' : n === 2 ? 'مرفق بها صورتان' : 'مرفق بها ' + n + ' صور'; },
      soon: 'نرد عليكم خلال 48 ساعة من وقت الإرسال.', reply: 'إضافة رد أو تفاصيل', solvedAsk: 'هل حُلّت المشكلة؟', yes: 'نعم، حُلّت', no: 'لا، ما زالت قائمة', rate: 'كيف كان الحل؟ (اختياري)', star: function (n) { return n + ' من 5'; }, confirm: 'تأكيد الحل', why: 'ما الذي لم يُحل؟', reopen: 'إعادة فتح الشكوى',
      solvedNote: 'إن لم يصلنا رد خلال 7 أيام من الحل، تُغلق الشكوى تلقائيًا.', closed: { complaint: 'هذه الشكوى مغلقة. إن ظهرت مشكلة جديدة، يسعدنا أن تكتبوا لنا.', idea: 'راجع فريقنا اقتراحكم. شكرًا لكم.' }, thanks: function (n) { return 'شكرًا على تقييمكم: ' + n + ' من 5.'; }, another: 'رسالة جديدة',
      off: 'استقبال الشكاوى من الموقع متوقف حاليًا. يسعدنا تواصلكم عبر واتساب.', loading: 'جارٍ التحميل…', help: 'هل تحتاجون إلى مساعدة؟', wa: 'التواصل عبر واتساب',
      net: 'تعذّر الاتصال. يُرجى التحقق من الإنترنت ثم المحاولة مرة أخرى.', check: 'يُرجى مراجعة البيانات المكتوبة.', badPhoto: 'تعذّرت قراءة هذه الصورة. يُرجى اختيار صورة أخرى.'
    },
    en: {
      title: 'Complaints & suggestions', intro: 'What you write reaches us directly, and we follow it up with you to the end.', tabNew: 'New message', tabTrack: 'Follow up',
      kind: 'What would you like to send?', kinds: { complaint: ['Complaint', 'We reply within 48 hours'], idea: ['Suggestion', 'An idea to improve your experience'] },
      type: { complaint: 'What is it about?', idea: 'What is your suggestion about?' },
      types: { complaint: { product: 'The product', delivery: 'Delivery', courier: 'The courier’s behaviour', service: 'Customer service', payment: 'Payment and amount', exchange: 'Exchange or return', site: 'The website', other: 'Something else' }, idea: { site: 'The website', product: 'A new product', delivery: 'Delivery', service: 'Customer service', other: 'Something else' } },
      hints: { courier: 'The courier will not see your complaint.', service: 'This complaint goes straight to the management.' },
      text: { complaint: 'What happened?', idea: 'What do you suggest?' }, textHint: 'The clearer the details, the faster we can solve it.',
      photos: 'Photos (optional, up to 3)', add: 'Add a photo', remove: 'Remove the photo', preparing: 'One moment…',
      order: 'Order number (if any)', orderHint: 'It is in your order confirmation', reach: 'How do we reach you?', reachHint: 'A phone number or an email is enough, and you may write both. You will need one of them to follow up.',
      phone: 'Phone number (WhatsApp)', email: 'Email', name: 'Name (optional)',
      privacy: 'We use these details to follow up your message and reply to you.', policy: 'Privacy policy', send: 'Send', sending: 'Sending…',
      need: { kind: 'Choose a complaint or a suggestion', type: 'Choose what it is about', text: 'Write the details', contact: 'Write a valid Egyptian phone number or an email', phone: 'This phone number is not correct', email: 'This email is not correct', order: 'This order number is not correct. You may leave it empty', photo: 'Wait until the photo is ready', number: 'The number has 5 digits, like ST-48271', stars: 'Choose the stars or skip the rating' },
      sentTitle: { complaint: 'We received your complaint', idea: 'Thank you for your suggestion' }, sentText: { complaint: 'Our team will review it and reply within 48 hours.', idea: 'Our team will review it. We appreciate you sharing it.' },
      yourNumber: 'Number', keep: 'Keep this number. You can follow up here with it and the phone number or email you wrote.', copy: 'Copy the number', copied: 'Copied', show: 'View details',
      photoFail: function (n) { return n === 1 ? 'We received your message, but one photo was not uploaded.' : 'We received your message, but ' + n + ' photos were not uploaded.'; }, again: 'Upload the photos again',
      trackIntro: 'Enter the number and the phone or email you left.', trackNumber: 'Complaint or suggestion number', contact: 'Phone number or email', find: 'Continue', finding: 'Searching…',
      words: { complaint: 'Complaint', idea: 'Suggestion' }, back: 'Another number', refresh: 'Refresh',
      stages: { complaint: { received: 'Received', reviewing: 'Under review', waiting: 'Waiting for your reply', solved: 'Solved', closed: 'Closed' }, idea: { received: 'Received', closed: 'Reviewed' } },
      us: 'Solita team', you: 'You', taken: 'Our team wrote this down for you.', withPhotos: function (n) { return n === 1 ? '1 photo attached' : n + ' photos attached'; },
      soon: 'We reply within 48 hours of your message.', reply: 'Add a reply or details', solvedAsk: 'Is the problem solved?', yes: 'Yes, it is solved', no: 'No, it is still there', rate: 'How was the solution? (optional)', star: function (n) { return n + ' of 5'; }, confirm: 'Confirm', why: 'What is not solved?', reopen: 'Reopen the complaint',
      solvedNote: 'If we do not hear from you within 7 days of solving it, the complaint closes by itself.', closed: { complaint: 'This complaint is closed. If a new problem appears, please write to us.', idea: 'Our team reviewed your suggestion. Thank you.' }, thanks: function (n) { return 'Thank you for your rating: ' + n + ' of 5.'; }, another: 'New message',
      off: 'Complaints from the website are paused for now. Please contact us on WhatsApp.', loading: 'Loading…', help: 'Need help?', wa: 'Contact us on WhatsApp',
      net: 'Could not connect. Check your internet and try again.', check: 'Check the details you wrote.', badPhoto: 'This photo could not be read. Choose another one.',
      errors: {
        PAGE_CLOSED: 'Complaints from the website are paused for now. Please contact us on WhatsApp.', NOT_FOUND: 'We found nothing with these details. Check the number and the phone or email you left.', TRY_LATER: 'Too many tries. Try again in an hour or contact us on WhatsApp.', RATE_LIMITED: 'Too many tries. Wait a minute and try again.',
        TOO_MANY: 'We received several messages from you today. You can add details to your earlier complaint, or contact us on WhatsApp.', PASS_EXPIRED: 'This page timed out. Enter the number and your phone or email again.', NOT_NOW: 'The complaint has changed. Refresh the page.',
        IMAGES_UNAVAILABLE: 'Photos cannot be uploaded now. Try later or send them on WhatsApp.', PHOTO_INVALID: 'This photo was not accepted. Add another one.', PHOTO_LIMIT: 'You reached the maximum number of photos.', NOT_POSSIBLE: 'This could not be done. Please contact us on WhatsApp.'
      }
    }
  };
  var lang = function () { try { return (window.__solLang ? window.__solLang() : document.documentElement.lang) === 'en' ? 'en' : 'ar'; } catch (e) { return 'ar'; } };
  var t = function () { return T[lang()]; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  /* Arabic and Persian digits are typed on many phones */
  var ascii = function (v) { return String(v).replace(/[٠-٩]/g, function (c) { return c.charCodeAt(0) - 1632; }).replace(/[۰-۹]/g, function (c) { return c.charCodeAt(0) - 1776; }).trim(); };
  var isPhone = function (v) { return /^(\+?20|0020)?0?1[0125]\d{8}$/.test(ascii(v).replace(/[\s()-]/g, '')); };
  var isEmail = function (v) { return /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]{2,}$/.test(v.trim()); };
  var when = function (d) { try { return new Date(d).toLocaleString(lang() === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' }); } catch (e) { return ''; } };

  /* ---------------- server ---------------- */
  function call(path, body, headers) {
    var ctl = window.AbortController ? new AbortController() : null, tm = ctl && setTimeout(function () { ctl.abort(); }, 25000);
    var raw = body && typeof Blob !== 'undefined' && body instanceof Blob;
    return fetch(API + path, {
      method: body ? 'POST' : 'GET', credentials: 'omit', signal: ctl ? ctl.signal : undefined,
      headers: Object.assign(body ? { 'Content-Type': raw ? body.type : 'application/json' } : {}, headers || {}), body: body ? (raw ? body : JSON.stringify(body)) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        clearTimeout(tm);
        if (r.ok && j.ok) return j;
        var e = j.error || {};
        throw { code: e.code || 'SERVER', text: e.code === 'VALIDATION_ERROR' ? 'check' : null, message: e.message };
      });
    }, function () { clearTimeout(tm); throw { code: 'NETWORK', text: 'net' }; });
  }
  function errText(e) {
    if (e.text) return t()[e.text];
    if (lang() === 'en') return T.en.errors[e.code] || T.en.errors.NOT_POSSIBLE;
    return e.message || t().net;
  }

  /* ---------------- state ---------------- */
  var root = null, S, settings = null;
  function reset(view) {
    var keep = S || {};
    S = { view: view || 'new', kind: '', type: '', text: '', order: '', phone: keep.phone || '', email: keep.email || '', name: keep.name || '', extra: '', photos: [], number: '', contact: '', busy: '', error: '', pass: '', c: null, sent: null, failed: 0, reply: '', answer: '', stars: 0, why: '', trial: keep.trial || false, max: 3 };
  }
  function readHash() {
    var h = location.hash, get = function (k) { var m = h.match(new RegExp('(?:^#|&)' + k + '=([\\w-]{1,20})')); return m ? m[1] : ''; };
    if (/^#trial\b/.test(h)) S.trial = true;
    if (get('n')) { S.view = 'track'; S.number = get('n'); }
    if (T.ar.types.complaint[get('type')]) { S.kind = 'complaint'; S.type = get('type'); }
    if (/^\d{1,9}$/.test(get('order'))) S.order = get('order');
  }

  function missing() {
    var n = t().need, phone = ascii(S.phone), email = S.email.trim();
    if (!S.kind) return n.kind;
    if (!S.type) return n.type;
    if (S.text.trim().length < 5) return n.text;
    if (S.photos.some(function (p) { return !p.blob; })) return n.photo;
    if (S.order.trim() && !/^#?\s*\d{1,9}$/.test(ascii(S.order))) return n.order;
    if (!phone && !email) return n.contact;
    if (phone && !isPhone(phone)) return n.phone;
    if (email && !isEmail(email)) return n.email;
    return '';
  }

  /* ---------------- actions ---------------- */
  function top() { if (root) { var y = root.getBoundingClientRect().top + scrollY - 90; scrollTo({ top: Math.max(0, y), behavior: 'auto' }); } }
  function fail(e) {
    S.busy = ''; S.error = errText(e);
    if (e.code === 'PASS_EXPIRED') { S.view = 'track'; S.c = null; S.pass = ''; }
    if (e.code === 'NOT_NOW' && S.pass) return refresh(S.error);
    draw();
  }
  function start(what) { if (S.busy) return false; S.busy = what; S.error = ''; draw(); return true; }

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
    [].slice.call(files, 0, S.max - S.photos.length).forEach(function (f) {
      var p = { blob: null, src: '' }; S.photos.push(p); S.error = '';
      shrink(f).then(function (b) { p.blob = b; p.src = URL.createObjectURL(b); draw(); }, function (e) { S.photos = S.photos.filter(function (x) { return x !== p; }); S.error = errText(e); draw(); });
    });
    draw();
  }
  /* The message is saved first, then its photos one by one: a photo that fails never loses the message. */
  function upload() {
    var left = S.photos.slice(), failed = [];
    return left.reduce(function (chain, p) {
      return chain.then(function () { return call('/photos', p.blob, { 'X-Complaint-Pass': S.pass }).catch(function () { failed.push(p); }); });
    }, Promise.resolve()).then(function () { S.photos = failed; S.failed = failed.length; });
  }

  function send() {
    var why = missing(); if (why) { S.error = why; return draw(); }
    if (!start('send')) return;
    var optional = function (v) { return v.trim() || undefined; };
    call('', { kind: S.kind, type: S.type, text: S.text.trim(), name: optional(S.name), phone: optional(ascii(S.phone)), email: optional(S.email), orderNumber: optional(ascii(S.order)), extra: S.extra || undefined }).then(function (j) {
      S.pass = j.pass; S.sent = { number: j.number, kind: S.kind };
      return upload().then(function () { S.busy = ''; S.view = 'sent'; draw(); top(); });
    }).catch(fail);
  }
  function track() {
    var number = ascii(S.number).replace(/^\W*(st)?[\s-]*/i, '').trim();
    var bad = !/^\d{5}$/.test(number) ? t().need.number : !isPhone(S.contact) && !isEmail(S.contact) ? t().need.contact : '';
    if (bad) { S.error = bad; return draw(); }
    if (!start('track')) return;
    call('/track', { number: number, contact: isEmail(S.contact) ? S.contact.trim() : ascii(S.contact) }).then(function (j) { S.pass = j.pass; S.photos = []; show(j.complaint); top(); }).catch(fail);
  }
  function show(c, error) { S.c = c; S.view = 'one'; S.busy = ''; S.error = error || ''; S.answer = ''; S.stars = 0; S.why = ''; draw(); }
  function refresh(error) { call('/view', { pass: S.pass }).then(function (j) { show(j.complaint, error); }).catch(function (e) { S.pass = e.code === 'PASS_EXPIRED' ? '' : S.pass; S.busy = ''; S.view = S.pass ? S.view : 'track'; S.error = errText(e); draw(); }); }
  function reply() {
    if (S.reply.trim().length < 2) { S.error = t().need.text; return draw(); }
    if (S.photos.some(function (p) { return !p.blob; })) { S.error = t().need.photo; return draw(); }
    if (!start('reply')) return;
    call('/reply', { pass: S.pass, text: S.reply.trim() }).then(function () { S.reply = ''; return upload(); }).then(function () { refresh(S.failed ? t().photoFail(S.failed) : ''); }).catch(fail);
  }
  function answer(solved) {
    if (!solved && S.why.trim().length < 5) { S.error = t().need.text; return draw(); }
    if (!start('answer')) return;
    call('/answer', solved ? { pass: S.pass, solved: true, stars: S.stars || undefined } : { pass: S.pass, solved: false, text: S.why.trim() }).then(function (j) { show(j.complaint); }).catch(fail);
  }

  /* ---------------- drawing ---------------- */
  var alertBox = function () { return S.error ? '<p class="cm-err" role="alert">' + esc(S.error) + '</p>' : ''; };
  var field = function (k, label, more, hint) { return '<label class="cm-f"><span>' + label + '</span><input data-k="' + k + '" value="' + esc(S[k]) + '" ' + more + '>' + (hint ? '<small>' + hint + '</small>' : '') + '</label>'; };
  var area = function (k, label, hint) { return '<label class="cm-f"><span>' + label + '</span><textarea data-k="' + k + '" rows="4" maxlength="2000">' + esc(S[k]) + '</textarea>' + (hint ? '<small>' + hint + '</small>' : '') + '</label>'; };
  var go = function (what, text, busy) { return '<button class="cm-go"' + (S.busy ? ' disabled' : '') + ' data-go="' + what + '">' + (S.busy === what ? busy || t().sending : text) + '</button>'; };
  var link = function (what, text) { return '<button type="button" class="cm-link" data-do="' + what + '">' + text + '</button>'; };

  function photos() {
    var x = t();
    if (settings && !settings.photos.available) return '';
    return '<div class="cm-f"><span>' + x.photos + '</span><div class="cm-photos">' + S.photos.map(function (p, i) {
      return '<div class="cm-photo">' + (p.src ? '<img src="' + esc(p.src) + '" alt=""><button type="button" data-del="' + i + '" aria-label="' + x.remove + '">×</button>' : '<span role="status">' + x.preparing + '</span>') + '</div>';
    }).join('') + (S.photos.length < S.max ? '<label class="cm-add"><input type="file" accept="image/*" multiple data-files><span>+<small>' + x.add + '</small></span></label>' : '') + '</div></div>';
  }
  function tabs() {
    var x = t(), tab = function (view, text) { return '<button type="button" data-view="' + view + '" aria-pressed="' + (S.view === view) + '">' + text + '</button>'; };
    return '<div class="cm-tabs">' + tab('new', x.tabNew) + tab('track', x.tabTrack) + '</div>';
  }
  function newView() {
    var x = t(), out = '';
    if (!settings) return '<p class="cm-card">' + x.loading + '</p>';
    if (!settings.open && !S.trial) return '<section class="cm-card"><p>' + x.off + '</p><a class="cm-go" href="' + WA + '" target="_blank" rel="noopener">' + x.wa + '</a></section>';
    out += '<fieldset><legend>' + x.kind + '</legend><div class="cm-two">' + ['complaint', 'idea'].map(function (k) {
      return '<label class="cm-opt' + (S.kind === k ? ' on' : '') + '"><input type="radio" name="cm-kind" data-set="kind" value="' + k + '"' + (S.kind === k ? ' checked' : '') + '><span><b>' + x.kinds[k][0] + '</b><small>' + x.kinds[k][1] + '</small></span></label>';
    }).join('') + '</div></fieldset>';
    if (S.kind) {
      out += '<fieldset><legend>' + x.type[S.kind] + '</legend><div class="cm-chips">' + Object.keys(x.types[S.kind]).map(function (k) {
        return '<label class="cm-chip' + (S.type === k ? ' on' : '') + '"><input type="radio" name="cm-type" data-set="type" value="' + k + '"' + (S.type === k ? ' checked' : '') + '>' + x.types[S.kind][k] + '</label>';
      }).join('') + '</div>' + (S.kind === 'complaint' && x.hints[S.type] ? '<p class="cm-dim" role="status">' + x.hints[S.type] + '</p>' : '') + '</fieldset>';
      out += area('text', x.text[S.kind], x.textHint) + photos() +
        field('order', x.order, 'inputmode="numeric" autocomplete="off" maxlength="12"', x.orderHint) +
        '<fieldset><legend>' + x.reach + '</legend><p class="cm-dim">' + x.reachHint + '</p>' +
        field('phone', x.phone, 'type="tel" dir="ltr" autocomplete="tel" maxlength="20" placeholder="01xxxxxxxxx"') + field('email', x.email, 'type="email" dir="ltr" autocomplete="email" maxlength="160"') + field('name', x.name, 'autocomplete="name" maxlength="80"') + '</fieldset>' +
        '<div class="cm-extra" aria-hidden="true"><input data-k="extra" tabindex="-1" autocomplete="off" value="' + esc(S.extra) + '"></div>' +
        '<p class="cm-dim">' + x.privacy + ' <a href="/pages/privacy-policy">' + x.policy + '</a></p>' + alertBox() + go('send', x.send);
    }
    return '<form class="cm-card" data-form="send" novalidate>' + out + '</form>';
  }
  function trackView() {
    var x = t();
    return '<form class="cm-card" data-form="track" novalidate><p>' + x.trackIntro + '</p>' + field('number', x.trackNumber, 'dir="ltr" autocomplete="off" maxlength="14" placeholder="ST-12345"') +
      field('contact', x.contact, 'dir="ltr" autocomplete="off" maxlength="160"') + alertBox() + go('track', x.find, x.finding) + '</form>';
  }
  function sentView() {
    var x = t(), k = S.sent.kind;
    return '<section class="cm-card cm-sent"><div class="cm-tick" aria-hidden="true">✓</div><h2 tabindex="-1" data-focus>' + x.sentTitle[k] + '</h2><p>' + x.sentText[k] + '</p>' +
      '<p class="cm-number"><small>' + x.yourNumber + '</small><b dir="ltr">' + esc(S.sent.number) + '</b></p><p>' + link('copy', S.copied ? x.copied : x.copy) + '</p><p class="cm-dim">' + x.keep + '</p>' +
      (S.failed ? '<p class="cm-err" role="alert">' + x.photoFail(S.failed) + '</p><p>' + link('again', S.busy ? x.sending : x.again) + '</p>' : '') + '<button type="button" class="cm-go" data-do="show">' + x.show + '</button></section>';
  }
  function solvedBox() {
    var x = t(), stars = '', i;
    for (i = 1; i <= 5; i++) stars += '<button type="button" data-star="' + i + '" class="' + (i <= S.stars ? 'on' : '') + '" aria-pressed="' + (i <= S.stars) + '" aria-label="' + x.star(i) + '">★</button>';
    return '<form class="cm-card" data-form="answer" novalidate><h2>' + x.solvedAsk + '</h2><div class="cm-two cm-ask">' + [['yes', x.yes], ['no', x.no]].map(function (o) {
      return '<button type="button" data-answer="' + o[0] + '" aria-pressed="' + (S.answer === o[0]) + '">' + o[1] + '</button>';
    }).join('') + '</div>' + (S.answer === 'yes' ? '<p><b>' + x.rate + '</b></p><div class="cm-stars">' + stars + '</div>' + alertBox() + go('answer', x.confirm) : S.answer === 'no' ? area('why', x.why) + alertBox() + go('answer', x.reopen) : alertBox() + '<p class="cm-dim">' + x.solvedNote + '</p>') + '</form>';
  }
  function oneView() {
    var x = t(), c = S.c, last = c.messages[c.messages.length - 1];
    var out = '<div class="cm-bar"><span>' + x.words[c.kind] + ' <b dir="ltr">' + esc(c.number) + '</b></span>' + link('back', x.back) + '</div>' +
      '<section class="cm-card"><div class="cm-row"><b>' + (x.types[c.kind][c.type] || '') + '</b><span class="cm-stage ' + c.status + '" data-focus tabindex="-1">' + (x.stages[c.kind][c.status] || '') + '</span></div>' +
      '<p class="cm-dim">' + when(c.at) + (c.takenByUs ? ' · ' + x.taken : '') + '</p><ol class="cm-talk">' + c.messages.map(function (m) {
        return '<li class="' + m.from + '"><div><b>' + x[m.from] + '</b> <small>' + when(m.at) + '</small></div><p>' + esc(m.text) + '</p>' + (m.photos ? '<small>' + x.withPhotos(m.photos) + '</small>' : '') + '</li>';
      }).join('') + '</ol>' + (c.kind === 'complaint' && c.canReply && c.status !== 'waiting' && (!last || last.from === 'you') ? '<p class="cm-dim">' + x.soon + '</p>' : '') +
      (c.stars ? '<p>' + x.thanks(c.stars) + '</p>' : '') + (c.status === 'closed' ? '<p class="cm-dim">' + x.closed[c.kind] + '</p>' : '') + (c.canReply || c.canAnswer ? link('refresh', x.refresh) : link('another', x.another)) + '</section>';
    if (c.canAnswer) out += solvedBox();
    if (c.canReply) out += '<form class="cm-card" data-form="reply" novalidate>' + area('reply', x.reply) + photos() + alertBox() + go('reply', x.send) + '</form>';
    return out;
  }
  var VIEWS = { new: newView, track: trackView, sent: sentView, one: oneView };
  function draw() {
    if (!root) return;
    /* keep the place of the keyboard: the same control is focused again after drawing */
    var a = document.activeElement, keys = ['data-k', 'data-set', 'data-do', 'data-view', 'data-star', 'data-answer'], id = a && root.contains(a) ? keys.filter(function (k) { return a.hasAttribute(k); })[0] : null;
    var sel = id ? '[' + id + '="' + a.getAttribute(id) + '"]' + (id === 'data-set' ? '[value="' + a.value + '"]' : '') : '';
    var pos = id === 'data-k' && a.type !== 'email' ? a.selectionStart : null, changed = root.getAttribute('data-now') !== S.view;
    root.dir = lang() === 'en' ? 'ltr' : 'rtl'; root.lang = lang(); root.setAttribute('data-now', S.view);
    root.innerHTML = '<header class="cm-head"><h1>' + t().title + '</h1><p>' + t().intro + '</p></header>' + (S.view === 'new' || S.view === 'track' ? tabs() : '') + VIEWS[S.view]() +
      '<p class="cm-help">' + t().help + ' <a href="' + WA + '" target="_blank" rel="noopener">' + t().wa + '</a></p>';
    var f = (changed && root.querySelector('[data-focus]')) || (sel && root.querySelector(sel));
    if (f) { f.focus({ preventScroll: true }); if (pos != null) try { f.setSelectionRange(pos, pos); } catch (e) { /* not a text field */ } }
  }

  /* ---------------- events (one listener each: the content is redrawn) ---------------- */
  var DO = {
    back: function () { reset('track'); }, another: function () { reset('new'); }, refresh: function () { refresh(''); }, show: function () { S.photos = []; refresh(''); },
    copy: function () { try { navigator.clipboard.writeText(S.sent.number).then(function () { S.copied = true; draw(); }, function () { /* not allowed: the number is on the screen */ }); } catch (e) { /* the same */ } },
    again: function () { if (start('again')) upload().then(function () { S.busy = ''; draw(); }); }
  };
  function listen() {
    root.addEventListener('input', function (e) { var k = e.target.getAttribute('data-k'); if (k) S[k] = e.target.value; });
    root.addEventListener('change', function (e) {
      var el = e.target, set = el.getAttribute('data-set');
      if (el.hasAttribute('data-files')) return addPhotos(el.files);
      if (!set) return;
      if (set === 'kind' && S.kind !== el.value) S.type = '';
      S[set] = el.value; S.error = ''; draw();
    });
    root.addEventListener('click', function (e) {
      var b = e.target.closest('button[type="button"]'); if (!b) return;
      if (b.hasAttribute('data-view')) { S.view = b.getAttribute('data-view'); S.error = ''; }
      else if (b.hasAttribute('data-del')) S.photos.splice(+b.getAttribute('data-del'), 1);
      else if (b.hasAttribute('data-star')) S.stars = S.stars === +b.getAttribute('data-star') ? 0 : +b.getAttribute('data-star');
      else if (b.hasAttribute('data-answer')) { S.answer = b.getAttribute('data-answer'); S.error = ''; }
      else DO[b.getAttribute('data-do')]();
      draw();
    });
    root.addEventListener('submit', function (e) {
      e.preventDefault();
      ({ send: send, track: track, reply: reply, answer: function () { answer(S.answer === 'yes'); } })[e.target.getAttribute('data-form')]();
    });
  }

  /* ---------------- styles: the store's own tokens, with the brand colors as fallback ---------------- */
  var CSS = 'body.cm-on .sr-hero,body.cm-on .page_content,body.cm-on .max-w-prose,body.cm-on .app_container>div.relative.py-16{display:none!important}' +
    '#cm-root{--b:var(--sol-text,#1C1C1A);--m:var(--sol-muted,rgba(28,28,26,.68));--l:var(--sol-line,rgba(28,28,26,.14));--c:var(--sol-surface,#EDE7DB);--bg:var(--sol-bg,#F5F1E8);--o:#4A5140;--ov:#F5F1E8;--bad:#9A4A30;--gold:#8A6417;max-width:640px;margin:0 auto;padding:28px 16px 64px;color:var(--b);font-family:"Thmanyah Sans",Tahoma,Arial,sans-serif;font-size:16px;line-height:1.7}' +
    'html[data-sol-theme="dark"] #cm-root{--o:#F5F1E8;--ov:#1C1C1A;--bad:#E0987C;--gold:#D9A94A}' +
    '#cm-root *{box-sizing:border-box}#cm-root h1,#cm-root h2{margin:0;font-family:"Thmanyah Serif Display","Thmanyah Sans",Tahoma,serif;line-height:1.3;color:inherit}#cm-root h1{font-size:34px}#cm-root h2{font-size:22px;margin-bottom:14px}#cm-root p{margin:0 0 8px}#cm-root a{color:inherit}' +
    '.cm-head{margin-bottom:20px}.cm-head p{color:var(--m)}.cm-card{display:block;background:var(--c);border-radius:22px;padding:22px 20px;margin:0 0 16px}' +
    '.cm-tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:14px;padding:5px;border-radius:999px;background:var(--c)}#cm-root .cm-tabs button{min-height:46px;border:0;border-radius:999px;background:none;color:inherit;font:inherit;font-weight:700;cursor:pointer}#cm-root .cm-tabs button[aria-pressed="true"]{background:var(--o);color:var(--ov)}' +
    '#cm-root fieldset{border:0;padding:0;margin:0 0 22px;min-width:0}#cm-root legend{padding:0;margin-bottom:10px;font-weight:700;font-size:17px}' +
    '.cm-f{display:block;margin:0 0 18px}.cm-f>span{display:block;font-weight:700;margin-bottom:6px}.cm-f>small,.cm-dim,.cm-opt small,.cm-talk small{color:var(--m);font-size:14px}' +
    '#cm-root .cm-f input:not([type="file"]),#cm-root .cm-f textarea{width:100%;min-height:50px;padding:11px 14px;border:1px solid var(--l);border-radius:14px;background:var(--bg);color:inherit;font:inherit;font-size:16px;text-align:start}#cm-root .cm-f input[dir="ltr"]{text-align:left}#cm-root .cm-f textarea{resize:vertical}' +
    '#cm-root :focus-visible{outline:2px solid var(--o);outline-offset:2px}' +
    '.cm-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}.cm-opt{display:flex;gap:12px;align-items:flex-start;padding:13px 14px;border-radius:16px;background:var(--bg);box-shadow:inset 0 0 0 1px var(--l);cursor:pointer}.cm-opt.on{box-shadow:inset 0 0 0 2px var(--o)}.cm-opt input{flex:none;width:20px;height:20px;margin:4px 0 0;accent-color:var(--o)}.cm-opt b,.cm-opt small{display:block}' +
    '.cm-chips{display:flex;flex-wrap:wrap;gap:8px}.cm-chip{position:relative;display:inline-flex;align-items:center;min-height:46px;padding:6px 16px;border-radius:999px;background:var(--bg);box-shadow:inset 0 0 0 1px var(--l);cursor:pointer}.cm-chip.on{background:var(--o);color:var(--ov);font-weight:700}.cm-chip input{position:absolute;inset:0;opacity:0;cursor:pointer}.cm-chip:focus-within{outline:2px solid var(--o);outline-offset:2px}.cm-chips+.cm-dim{margin-top:10px!important}' +
    '.cm-photos{display:flex;flex-wrap:wrap;gap:10px}.cm-photo,.cm-add{position:relative;width:104px;height:104px;border-radius:16px;overflow:hidden;background:var(--l)}.cm-photo img{width:100%;height:100%;object-fit:cover}.cm-photo span{display:flex;height:100%;align-items:center;justify-content:center;font-size:13px;font-weight:700}' +
    '#cm-root .cm-photo button{position:absolute;top:2px;inset-inline-end:2px;width:44px;height:44px;border:0;background:none;color:#fff;font-size:22px;line-height:1;cursor:pointer;text-shadow:0 0 6px #000,0 0 2px #000}' +
    '.cm-add{cursor:pointer;background:none;border:1.5px dashed var(--m)}.cm-add:focus-within{outline:2px solid var(--o);outline-offset:2px}.cm-add input{position:absolute;inset:0;opacity:0;cursor:pointer;font-size:0}.cm-add span{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;font-size:26px;line-height:1.1}.cm-add small{font-size:13px;margin-top:4px}' +
    '.cm-extra{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}' +
    '#cm-root .cm-go{display:flex;align-items:center;justify-content:center;width:100%;min-height:54px;margin-top:14px;border:0;border-radius:999px;background:var(--o);color:var(--ov);font:inherit;font-weight:700;font-size:17px;cursor:pointer;text-decoration:none;transition:transform .15s ease,opacity .15s ease}#cm-root .cm-go:active{transform:scale(.98)}#cm-root .cm-go:disabled{opacity:.6;cursor:default}' +
    '#cm-root .cm-link{border:0;background:none;padding:10px 0;color:inherit;font:inherit;font-size:15px;text-decoration:underline;text-underline-offset:4px;cursor:pointer}#cm-root .cm-err{color:var(--bad);font-weight:700;margin:0 0 6px}.cm-help{text-align:center;color:var(--m)}.cm-help a{display:inline-block;padding:8px 0}' +
    '.cm-sent{text-align:center;padding:36px 22px!important}.cm-tick{width:64px;height:64px;margin:0 auto 16px;border-radius:50%;background:var(--o);color:var(--ov);font-size:30px;line-height:64px}.cm-number{margin:18px 0 4px!important;padding:14px;border-radius:16px;background:var(--bg)}.cm-number small{display:block;color:var(--m)}.cm-number b{font-size:30px;letter-spacing:1px}#cm-root [data-focus]:focus{outline:0}' +
    '.cm-bar,.cm-row{display:flex;justify-content:space-between;align-items:center;gap:12px}.cm-row b{font-size:18px}.cm-stage{padding:4px 14px;border-radius:999px;background:var(--bg);font-weight:700;font-size:14px;white-space:nowrap}.cm-stage.waiting{background:var(--gold);color:var(--bg)}.cm-stage.solved{background:var(--o);color:var(--ov)}' +
    '.cm-talk{list-style:none;margin:14px 0;padding:0}.cm-talk li{margin:0 0 10px;padding:12px 14px;border-radius:16px;background:var(--bg)}.cm-talk li.us{border-inline-start:4px solid var(--o)}.cm-talk p{margin:4px 0 0!important;white-space:pre-line;overflow-wrap:anywhere}' +
    '#cm-root .cm-ask button{min-height:52px;padding:8px 12px;border:0;border-radius:16px;background:var(--bg);box-shadow:inset 0 0 0 1px var(--l);color:inherit;font:inherit;font-weight:700;cursor:pointer}#cm-root .cm-ask button[aria-pressed="true"]{box-shadow:inset 0 0 0 2px var(--o)}.cm-ask{margin-bottom:16px}' +
    '.cm-stars{display:flex;justify-content:center;gap:4px}#cm-root .cm-stars button{width:52px;height:52px;padding:0;border:0;background:none;color:var(--m);opacity:.45;font-size:36px;line-height:1;cursor:pointer}#cm-root .cm-stars button.on{color:var(--gold);opacity:1}' +
    '@media(max-width:360px){.cm-two{grid-template-columns:1fr}}@media(prefers-reduced-motion:reduce){#cm-root *{transition:none!important}}';

  /* ---------------- ways in: the header link's English name, and the phone menu (once the page is open) ---------------- */
  var N = { ar: 'الشكاوى والمقترحات', en: 'Complaints & suggestions' };
  function entries() {
    if (document.querySelector('.ab-nav--ready')) document.querySelectorAll('.ab-header .ab-nav a,.ab-header .ab-header-mobile-strip-track a').forEach(function (a) { if (a.pathname.replace(/\/+$/, '') === PAGE && a.textContent !== N[lang()]) a.textContent = N[lang()]; });
    var cfg = window.__solCfgAll, menu = document.querySelector('.sol-mm .sol-mm-sec'); if (!menu || !cfg || !cfg.complaints || !cfg.complaints.open) return;
    var mine = menu.querySelector('.cm-nav:not(.xc-nav)'), shop;
    if (mine && mine.lang !== lang()) { mine.remove(); mine = null; }
    if (mine || !(shop = menu.querySelector('.sol-mm-shop:last-child'))) return;
    var c = shop.cloneNode(true); c.classList.remove('xc-nav'); c.classList.add('cm-nav'); c.setAttribute('href', PAGE); (c.querySelector('span') || c).textContent = N[lang()]; c.lang = lang(); menu.appendChild(c);
  }

  /* ---------------- router (the store is a single-page app) ---------------- */
  function css() { if (!document.getElementById('cm-css')) { var st = document.createElement('style'); st.id = 'cm-css'; st.textContent = CSS; document.head.appendChild(st); } }
  function open() {
    css();
    var host = document.querySelector('.app_container>div.relative') || document.querySelector('main') || document.body;
    root = document.createElement('div'); root.id = 'cm-root';
    if (host === document.body) host.appendChild(root); else host.parentNode.insertBefore(root, host.nextSibling);
    document.body.classList.add('cm-on');
    if (!S) { reset(); readHash(); }
    listen(); draw();
    if (settings) return;
    /* when the answer does not come, the form is shown: the server decides when he sends */
    call('/settings').then(function (j) { settings = j; }, function () { settings = { open: true, photos: { available: true, max: 3 } }; }).then(function () { if (S) { S.max = settings.photos.max; draw(); } });
  }
  function tick() {
    entries();
    if (location.pathname.replace(/\/+$/, '') !== PAGE) { if (root) { root.remove(); root = null; S = null; document.body.classList.remove('cm-on'); } return; }
    if (!root || !document.body.contains(root)) return open();
    if (lang() !== root.lang) { S.error = ''; draw(); }
  }
  addEventListener('hashchange', function () { if (root && location.hash) { reset(); readHash(); draw(); } });
  /* start only after the store's React app has hydrated (same rule as the size guide page) */
  var started = false, begin = function () { if (started) return; started = true; setTimeout(function () { tick(); setInterval(tick, 400); }, 300); };
  (function wait() { if (window.next && window.next.router) return begin(); if (!started) setTimeout(wait, 80); })();
  if (document.readyState === 'complete') begin(); else addEventListener('load', begin);
})();
