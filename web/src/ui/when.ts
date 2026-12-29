/** Dates for visitors: their own time first, UTC beside it. Shared by /check and /order. */

export function when(ms: number, timeZone?: string): { weekday: string; date: string; time: string; year: string } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms);
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
  return { weekday: get('weekday'), date: `${get('weekday')} ${get('day')} ${get('month')}`, time: `${get('hour')}:${get('minute')}`, year: get('year') };
}

export const utc = (ms: number) => when(ms, 'UTC');

/** "Mon 28 Dec, 09:00 your time (Mon 01:00 UTC)"; just the UTC time for a visitor already on UTC. */
export function bothTimes(ms: number): string {
  const u = utc(ms);
  if (new Date(ms).getTimezoneOffset() === 0) return `${u.date}, ${u.time} UTC`;
  const here = when(ms);
  return `${here.date}, ${here.time} your time (${here.weekday === u.weekday ? '' : `${u.weekday} `}${u.time} UTC)`;
}
