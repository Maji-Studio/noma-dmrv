const DAY = 86_400_000;
const DAILY_DAYS = 7;
const WEEKLY_DAYS = 35;
const MONTHLY_DAYS = 365;

export function parseDumpTimestamp(name: string): number | null {
  const match = /^noma-(?:production|staging)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.dump$/.exec(name);
  if (!match || match[0] !== name) return null;
  const [, year, month, day, hour, minute, second] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : null;
}

export function planRetention(names: string[], now: Date) {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid retention clock");
  const reasons = new Map<string, string>();
  const dated = names.flatMap(name => {
    const time = parseDumpTimestamp(name);
    if (time !== null) return [{ name, time }];
    reasons.set(name, "unrecognized name");
    return [];
  }).sort((a, b) => a.time - b.time);

  const weeks = new Map<number, string>();
  const months = new Map<string, string>();
  for (const { name, time } of dated) {
    const age = (now.getTime() - time) / DAY;
    if (age <= DAILY_DAYS) reasons.set(name, "last 7 days or newer");
    else if (age <= WEEKLY_DAYS) {
      // Monday is day zero in each ISO week.
      const monday = Math.floor(time / DAY) - (new Date(time).getUTCDay() + 6) % 7;
      if (!weeks.has(monday)) weeks.set(monday, name);
    } else if (age <= MONTHLY_DAYS) {
      const month = new Date(time).toISOString().slice(0, 7);
      if (!months.has(month)) months.set(month, name);
    }
  }
  for (const name of [...weeks.values()].slice(-5)) reasons.set(name, "earliest in ISO week");
  for (const name of [...months.values()].slice(-12)) reasons.set(name, "earliest in calendar month");
  const newest = dated.at(-1);
  if (newest) reasons.set(newest.name, "newest dump");
  return {
    keep: Array.from(reasons, ([name, reason]) => ({ name, reason })),
    delete: names.filter(name => !reasons.has(name)),
  };
}
