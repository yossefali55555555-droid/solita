/**
 * Small fetch wrapper for the Solita API.
 *  - Cookies carry the session (HttpOnly; never readable from JS).
 *  - Every unsafe request sends the CSRF token in X-CSRF-Token.
 *  - Errors are thrown as ApiError with the server's Arabic message.
 *
 * VITE_API_BASE_URL is only needed if the API is hosted on a different origin;
 * by default the frontend calls /api on its own origin.
 */

import { clearCached } from './dataCache.js';

const BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
let csrfToken = null;

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function readCsrfCookie() {
  const match = document.cookie.match(/(?:^|;\s*)(?:__Host-)?solita_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function setCsrfToken(token) {
  if (token) csrfToken = token;
}

async function ensureCsrf() {
  csrfToken = readCsrfCookie() || csrfToken;
  if (csrfToken) return csrfToken;
  const res = await fetch(`${BASE_URL}/api/auth/csrf`, { credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  csrfToken = data.csrfToken || readCsrfCookie();
  return csrfToken;
}

/**
 * Step-up (phase 3): a dangerous action may answer 403 STEP_UP_REQUIRED.
 * The app registers a handler that asks for the authenticator code (or the
 * password), calls POST /auth/step-up and resolves; the request is then sent
 * again once. Cancelling rejects and the original error is shown.
 */
let stepUpHandler = null;
export function setStepUpHandler(fn) {
  stepUpHandler = fn;
}

/**
 * An edit of an order that a colleague follows answers 409 COLLEAGUE_ORDER. The
 * app asks «الطلب ده مع (الاسم)، تكمل؟» and, on yes, the request is sent again
 * with the header that says so.
 */
let colleagueHandler = null;
export function setColleagueHandler(fn) {
  colleagueHandler = fn;
}

const listeners = new Set();
/** Subscribe to 401 responses (session expired). */
export function onUnauthorized(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Identical GETs that are on their way at the same time share one request (two cards
 * of a page often need the same figures). A change by the user ends the sharing, so
 * a reload after it never gets an answer that was read before it.
 */
const inFlight = new Map();
function forgetReads() {
  inFlight.clear();
  clearCached();
}

function sharedGet(path, query) {
  const key = `${path}?${JSON.stringify(query || {})}`;
  const running = inFlight.get(key);
  if (running) return running;
  const request = apiRequest('GET', path, { query }).finally(() => {
    if (inFlight.get(key) === request) inFlight.delete(key);
  });
  inFlight.set(key, request);
  return request;
}

async function change(method, path, options) {
  forgetReads();
  try {
    return await apiRequest(method, path, options);
  } finally {
    forgetReads();
  }
}

export async function apiRequest(method, path, { body, query, raw, retryCsrf = true, retryStepUp = true, colleagueConfirmed = false } = {}) {
  const url = new URL(`${BASE_URL}/api${path}`, window.location.origin);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
    }
  }
  const headers = { Accept: 'application/json' };
  const unsafe = !['GET', 'HEAD'].includes(method);
  if (unsafe) {
    headers['Content-Type'] = raw ? raw.type : 'application/json'; // raw = a file (a ticket picture) sent as it is
    headers['X-CSRF-Token'] = await ensureCsrf();
    if (colleagueConfirmed) headers['X-Colleague-Confirmed'] = '1';
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'include',
      body: unsafe ? (raw || JSON.stringify(body ?? {})) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'تعذر الاتصال بالخادم. تحقق من الإنترنت وحاول مرة أخرى.');
  }

  const data = await res.json().catch(() => null);
  if (res.ok) return data;

  const error = data?.error || {};
  if (res.status === 403 && error.code === 'CSRF_INVALID' && retryCsrf) {
    csrfToken = null;
    await fetch(`${BASE_URL}/api/auth/csrf`, { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => setCsrfToken(d.csrfToken))
      .catch(() => {});
    return apiRequest(method, path, { body, query, raw, retryCsrf: false, retryStepUp, colleagueConfirmed });
  }
  if (res.status === 403 && error.code === 'STEP_UP_REQUIRED' && retryStepUp && stepUpHandler) {
    const confirmed = await stepUpHandler(error.details || {}).catch(() => false);
    if (confirmed) return apiRequest(method, path, { body, query, raw, retryCsrf, retryStepUp: false, colleagueConfirmed });
  }
  if (res.status === 409 && error.code === 'COLLEAGUE_ORDER' && !colleagueConfirmed && colleagueHandler) {
    const goOn = await colleagueHandler(error.details || {}).catch(() => false);
    if (goOn) return apiRequest(method, path, { body, query, raw, retryCsrf, retryStepUp, colleagueConfirmed: true });
    throw new ApiError(409, 'COLLEAGUE_ORDER', 'لم يتم أي تعديل.');
  }
  const signInStep = path.startsWith('/auth/login') || path.startsWith('/auth/2fa/') || path.startsWith('/auth/step-up');
  if (res.status === 401 && !signInStep) {
    forgetReads();
    listeners.forEach((fn) => fn());
  }
  // No JSON body on a 5xx means the API itself is not running (e.g. the dev proxy got no answer).
  if (!data && res.status >= 500) {
    throw new ApiError(res.status, 'SERVER_UNAVAILABLE', 'الخادم لا يستجيب. تأكد أن خادم الـ API يعمل ثم حاول مرة أخرى.');
  }
  throw new ApiError(res.status, error.code || 'ERROR', error.message || 'حدث خطأ غير متوقع', error.details);
}

/** GET a file (e.g. the server-built CSV) and hand it to the browser as a download. */
export async function downloadFile(path, { query, filename = 'download' } = {}) {
  const url = new URL(`${BASE_URL}/api${path}`, window.location.origin);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  let res;
  try {
    res = await fetch(url, { credentials: 'include' });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'تعذر الاتصال بالخادم. تحقق من الإنترنت وحاول مرة أخرى.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error?.code || 'ERROR', data?.error?.message || 'تعذر تنزيل الملف', data?.error?.details);
  }
  const blob = await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

export const api = {
  get: sharedGet,
  post: (path, body) => change('POST', path, { body }),
  patch: (path, body) => change('PATCH', path, { body }),
  /** POST a file (Blob) as the raw body. */
  upload: (path, file) => change('POST', path, { raw: file }),
};
