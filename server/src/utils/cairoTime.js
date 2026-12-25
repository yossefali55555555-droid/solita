/**
 * Cairo calendar helpers (Egypt has summer time again, so the offset is
 * read from Intl for every date instead of a fixed +2).
 *
 * The courier week (feature 2) runs Friday 00:00 → Thursday 23:59:59.999,
 * Cairo time: couriers do not work on Friday and Saturday, so it closes
 * at the end of the last working day.
 */

const FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
});
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const DAY_MS = 24 * 60 * 60 * 1000;

function parts(date) {
  const p = Object.fromEntries(FMT.formatToParts(new Date(date)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second), weekday: WEEKDAYS[p.weekday] };
}

/** Milliseconds Cairo is ahead of UTC at that instant. */
function offsetMs(date) {
  const t = new Date(date).getTime();
  const p = parts(t);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
}

/** The UTC instant of 00:00 Cairo time on the given Cairo calendar day. */
export function cairoMidnight(y, m, d) {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMs(guess);
  t = guess - offsetMs(t); // a second pass settles the days summer time starts or ends
  return new Date(t);
}

/** The Cairo hour (0-23) of `date`. */
export const cairoHour = (date = new Date()) => parts(date).h;

/** The instant of `hour`:00 Cairo time on the Cairo day of `date`, or `days` days later. */
export function cairoHourOn(date, hour, days = 0) {
  const p = parts(date);
  const guess = Date.UTC(p.y, p.m - 1, p.d + days, hour);
  return new Date(guess - offsetMs(guess - offsetMs(guess)));
}

/** "2026-12-17" for the Cairo calendar day of `date`. */
export function cairoDay(date = new Date()) {
  const p = parts(date);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** The same time of day, `days` working days later (Sunday to Thursday, Cairo). */
export function addWorkingDays(date, days) {
  let t = new Date(date).getTime();
  for (let left = days; left > 0; ) {
    t += DAY_MS;
    if (parts(t).weekday < 5) left -= 1;
  }
  return new Date(t);
}

/** The courier week that contains `date`: { start, end, label } (label = the Friday it starts, Cairo day). */
export function courierWeekOf(date = new Date()) {
  const p = parts(date);
  const back = (p.weekday - 5 + 7) % 7; // days since Friday
  const noon = Date.UTC(p.y, p.m - 1, p.d, 12) - back * DAY_MS; // calendar arithmetic on a noon, safe from offsets
  const f = new Date(noon);
  const start = cairoMidnight(f.getUTCFullYear(), f.getUTCMonth() + 1, f.getUTCDate());
  const n = new Date(noon + 7 * DAY_MS);
  const nextStart = cairoMidnight(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate());
  const label = `${f.getUTCFullYear()}-${String(f.getUTCMonth() + 1).padStart(2, '0')}-${String(f.getUTCDate()).padStart(2, '0')}`;
  return { start, end: new Date(nextStart.getTime() - 1), label };
}
