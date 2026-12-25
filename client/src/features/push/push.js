import { useCallback, useEffect, useState } from 'react';
import { api } from '../../services/api.js';

/**
 * Notifications on this device. Each browser or phone is switched on by itself;
 * the browser remembers the permission, the server remembers the device.
 */

const CHANGED = 'solita:push-changed';
const flag = (userId) => `solita-push:${userId}`;
const wanted = (userId) => localStorage.getItem(flag(userId)) === '1';

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const bytes = (base64url) => Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameKey = (sub, key) => {
  const a = sub.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey);
  const b = bytes(key);
  return !a || (a.length === b.length && a.every((v, i) => v === b[i]));
};

const currentSub = async () => (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();

/** Makes sure this device is registered here and on the server. */
async function connect(key) {
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  const { endpoint, keys } = sub.toJSON();
  await api.post('/auth/push/on', { endpoint, keys });
}

/** on | off | denied | home (an iPhone that has to add the app to its home screen first) | unsupported */
async function readState(userId) {
  if (!supported()) return isIos() && !isInstalled() ? 'home' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && wanted(userId) && (await currentSub()) ? 'on' : 'off';
}

const reconnected = new Set(); // once per visit and person

export function usePush(user) {
  const id = user?.id || user?._id;
  const [info, setInfo] = useState(null);
  const load = useCallback(async () => {
    if (!id) return;
    try {
      const { key } = await api.get('/auth/push');
      if (key && supported() && Notification.permission === 'granted' && wanted(id) && !reconnected.has(id)) {
        reconnected.add(id);
        await connect(key).catch(() => {});
      }
      const [{ devices }, state] = await Promise.all([api.get('/auth/push'), readState(id)]);
      setInfo({ key, devices, state, lost: wanted(id) && state !== 'on' });
    } catch {
      setInfo(null); // offline or signed out: say nothing
    }
  }, [id]);
  useEffect(() => {
    const again = () => load();
    const first = setTimeout(again);
    window.addEventListener(CHANGED, again);
    return () => {
      clearTimeout(first);
      window.removeEventListener(CHANGED, again);
    };
  }, [load]);
  return info;
}

const changed = () => window.dispatchEvent(new Event(CHANGED));

export async function switchOn(user, key) {
  // Asked first: browsers only allow the question right after a press.
  const answer = await Notification.requestPermission();
  if (answer === 'granted') {
    await connect(key);
    localStorage.setItem(flag(user.id || user._id), '1');
  }
  changed();
  return answer === 'granted';
}

export async function switchOff(user) {
  localStorage.removeItem(flag(user.id || user._id));
  const sub = await currentSub();
  if (sub) {
    await api.post('/auth/push/off', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  changed();
}

export async function sendTest() {
  const sub = await currentSub();
  return sub ? (await api.post('/auth/push/test', { endpoint: sub.endpoint })).sent : 0;
}

/** Signing out stops this device; it comes back by itself when the same person signs in here again. */
export async function pauseDevice() {
  reconnected.clear();
  if (!supported()) return;
  const sub = await currentSub();
  if (sub) await api.post('/auth/push/off', { endpoint: sub.endpoint });
}

/** The red strip: only when the server is ready and nothing would reach this person here. */
export const needsAttention = (info) => Boolean(info?.key && info.state !== 'on' && info.state !== 'unsupported' && (info.lost || info.devices === 0));

/** A press on a notification while the app is open: go there without reloading. `onPushed`: one has just arrived. */
export function usePushMessages(navigate, onPushed) {
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return undefined;
    const listen = ({ data }) => {
      if (data?.type === 'solita:open' && /^\/(?!\/)/.test(data.url)) navigate(data.url);
      if (data?.type === 'solita:pushed' || data?.type === 'solita:open') onPushed();
    };
    sw.addEventListener('message', listen);
    return () => sw.removeEventListener('message', listen);
  }, [navigate, onPushed]);
}
