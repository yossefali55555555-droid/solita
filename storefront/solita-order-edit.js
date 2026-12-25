/* Solita — «طلب تعديل» on the tracking page (/track/<order id>), follow-up phase 4.
   Separate file: removing its <script> line from the head code turns it off. Nothing changes on the order from here:
   the request goes to the staff, who edit the order or refuse with a reason. The box is hidden once the parcel is on
   its way. An order that was made again with another number shows the link of the new one. */
(function () {
  if (window.__solOrderEdit) return; window.__solOrderEdit = 1;
  var API = window.SOL_OE_API || 'https://solita-ashy.vercel.app/api/public/order-edit';
  var UUID = /^\/track\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

  var T = {
    ar: {
      title: 'هل تريد تعديل طلبك؟', intro: 'يمكنك طلب التعديل قبل خروج الطلب للشحن. لا يتغير طلبك إلا بعد موافقتنا.', open: 'طلب تعديل',
      kind: 'ما الذي تريد تعديله؟', kinds: { size: 'المقاس', contact: 'العنوان أو رقم الهاتف', products: 'إضافة منتج أو حذفه', other: 'أمر آخر' },
      text: 'اكتب التعديل المطلوب', send: 'إرسال طلب التعديل', sending: 'جارٍ الإرسال…',
      waiting: 'وصلنا طلبك، وسنراجعه ونبلغك بالنتيجة قبل الشحن.', done: 'تم تعديل طلبك. قد تعرض هذه الصفحة بيانات الطلب قبل التعديل.', rejected: 'تعذّر تنفيذ التعديل الذي طلبته، وطلبك مستمر كما هو.', reason: 'السبب: ',
      moved: 'عدّلنا طلبك وأنشأنا بدلًا منه الطلب رقم ', go: 'متابعة الطلب الجديد',
      short: 'يُرجى كتابة التعديل المطلوب.', late: 'لم يعد تعديل هذا الطلب ممكنًا من هنا. يُرجى التواصل معنا عبر واتساب.', busy: 'يوجد ضغط الآن. يُرجى المحاولة بعد قليل.', net: 'تعذّر الاتصال. يُرجى التحقق من الإنترنت ثم المحاولة مرة أخرى.'
    },
    en: {
      title: 'Need to change your order?', intro: 'You can ask for a change before the order ships. Nothing changes until we approve it.', open: 'Request a change',
      kind: 'What would you like to change?', kinds: { size: 'Size', contact: 'Address or phone number', products: 'Add or remove a product', other: 'Something else' },
      text: 'Describe the change', send: 'Send request', sending: 'Sending…',
      waiting: 'We received your request. We will review it and tell you the result before shipping.', done: 'Your order was updated. This page may still show the details from before the change.', rejected: 'We could not make the change you asked for. Your order continues as it is.', reason: 'Reason: ',
      moved: 'We updated your order and replaced it with order number ', go: 'Track the new order',
      short: 'Please describe the change.', late: 'This order can no longer be changed from here. Please contact us on WhatsApp.', busy: 'We are busy right now. Please try again shortly.', net: 'Could not connect. Check your internet and try again.'
    }
  };
  var CSS = '#oe-root{max-width:480px;margin:16px auto;padding:0 12px;font:inherit;color:#1c1c1a}#oe-root .oe-box{padding:16px;border:1px solid #d9d5cc;border-radius:12px;background:#fff}#oe-root h2{margin:0 0 6px;font-size:1.1rem;line-height:1.5}#oe-root p{margin:0 0 12px;line-height:1.7;overflow-wrap:anywhere}#oe-root p:last-child,#oe-root form{margin:0}#oe-root label{display:block;margin:0 0 6px;font-weight:600}#oe-root select,#oe-root textarea{display:block;width:100%;box-sizing:border-box;min-height:46px;margin:0 0 12px;padding:10px;border:1px solid #a9a498;border-radius:8px;background:#fff;color:inherit;font:inherit;font-size:16px}#oe-root .oe-btn{display:flex;align-items:center;justify-content:center;width:100%;box-sizing:border-box;min-height:48px;padding:10px 16px;border:0;border-radius:8px;background:#4a5140;color:#fff;font:inherit;font-weight:700;text-align:center;text-decoration:none;cursor:pointer}#oe-root .oe-btn[disabled]{opacity:.6}#oe-root .oe-err{color:#b42318}html[data-sol-theme=dark] #oe-root{color:#f2efe8}html[data-sol-theme=dark] #oe-root .oe-box{background:#23231f;border-color:#4a4a43}html[data-sol-theme=dark] #oe-root select,html[data-sol-theme=dark] #oe-root textarea{background:#1a1a17;border-color:#77746c}html[data-sol-theme=dark] #oe-root .oe-err{color:#ff9d92}';

  var lang = function () { try { return (window.__solLang ? window.__solLang() : document.documentElement.lang) === 'en' ? 'en' : 'ar'; } catch (e) { return 'ar'; } };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  var S = { id: '', state: null, open: false, kind: 'size', text: '', busy: false, error: '' };

  function call(body) {
    var ctl = window.AbortController ? new AbortController() : null, tm = ctl && setTimeout(function () { ctl.abort(); }, 20000);
    return fetch(API, { method: 'POST', credentials: 'omit', signal: ctl ? ctl.signal : undefined, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return r.status === 429 ? { busy: true } : r.ok ? j : { broken: true }; }); }, function () { return { broken: true }; })
      .then(function (j) { clearTimeout(tm); return j; });
  }
  function read(id) {
    call({ act: 'state', id: id }).then(function (j) { if (S.id === id && j.ok) { S.state = j; draw(); } });
  }

  function html() {
    var t = T[lang()], s = S.state;
    if (!s) return '';
    if (s.movedTo) return '<p role="status">' + t.moved + '<b dir="ltr">' + esc(s.number) + '</b>.</p><a class="oe-btn" href="/track/' + encodeURIComponent(s.movedTo) + '">' + t.go + '</a>';
    if (s.waiting) return '<p role="status">' + t.waiting + '</p>';
    var out = s.result === 'done' ? '<p role="status">' + t.done + '</p>' : s.result === 'rejected' ? '<p role="status">' + t.rejected + (s.answer ? ' ' + t.reason + esc(s.answer) : '') + '</p>' : '';
    var err = S.error ? '<p class="oe-err" role="alert">' + t[S.error] + '</p>' : '';
    if (!s.can) return out + err;
    out += '<h2>' + t.title + '</h2><p>' + t.intro + '</p>';
    if (!S.open) return out + '<button type="button" class="oe-btn" data-oe="open">' + t.open + '</button>';
    return out + '<form novalidate><label for="oe-kind">' + t.kind + '</label><select id="oe-kind">' + Object.keys(t.kinds).map(function (k) { return '<option value="' + k + '"' + (k === S.kind ? ' selected' : '') + '>' + t.kinds[k] + '</option>'; }).join('') +
      '</select><label for="oe-text">' + t.text + '</label><textarea id="oe-text" rows="3" maxlength="500">' + esc(S.text) + '</textarea>' + err + '<button class="oe-btn"' + (S.busy ? ' disabled' : '') + '>' + (S.busy ? t.sending : t.send) + '</button></form>';
  }
  function draw() {
    var root = document.getElementById('oe-root'); if (!root) return;
    var inner = html();
    root.lang = lang(); root.dir = lang() === 'en' ? 'ltr' : 'rtl';
    root.innerHTML = inner ? '<div class="oe-box">' + inner + '</div>' : '';
  }
  function send() {
    if (S.busy) return;
    if (S.text.trim().length < 3) { S.error = 'short'; draw(); return; }
    var id = S.id; S.busy = true; S.error = ''; draw();
    call({ act: 'send', id: id, kind: S.kind, text: S.text.trim() }).then(function (j) {
      if (S.id !== id) return;
      S.busy = false;
      if (j.ok) { S.state = { ok: true, waiting: true }; S.open = false; S.text = ''; }
      else if (j.late) { S.state = { ok: true, can: false }; S.error = 'late'; }
      else S.error = j.busy ? 'busy' : 'net';
      draw();
    });
  }

  function mount() {
    var m = location.pathname.match(UUID), root = document.getElementById('oe-root');
    if (!m) { if (root) root.remove(); S.id = ''; return; }
    /* under the road when it is there, else under EasyOrders' own invoice */
    var after = document.querySelector('.srt-page') || document.querySelector('.ab-invoice');
    if (!after) return;
    if (!document.getElementById('oe-css')) { var st = document.createElement('style'); st.id = 'oe-css'; st.textContent = CSS; document.head.appendChild(st); }
    if (!root) {
      root = document.createElement('div'); root.id = 'oe-root';
      root.addEventListener('click', function (e) { if (e.target.closest('[data-oe=open]')) { S.open = true; draw(); var k = document.getElementById('oe-kind'); if (k) k.focus(); } });
      root.addEventListener('input', function (e) { if (e.target.id === 'oe-text') S.text = e.target.value; });
      root.addEventListener('change', function (e) { if (e.target.id === 'oe-kind') S.kind = e.target.value; });
      root.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    }
    if (root.previousElementSibling !== after) { after.parentNode.insertBefore(root, after.nextSibling); draw(); }
    var id = m[1].toLowerCase();
    if (S.id !== id) { S = { id: id, state: null, open: false, kind: 'size', text: '', busy: false, error: '' }; draw(); read(id); }
    else if (root.lang !== lang()) draw();
  }
  mount(); setInterval(mount, 500);
})();
