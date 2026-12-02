const DAY = 86_400_000;
const DAILY_DAYS = 7;
const WEEKLY_DAYS = 35;
const MONTHLY_DAYS = 365;

// Canonical dump name. dump-db.sh writes it (date -u +%Y%m%d-%H%M%S) and
// restore-db.sh validates Spaces keys against the same shape.
export function parseDumpTimestamp(name: string): number | null {
  const match = /^noma-(?:production|staging)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.dump$/.exec(name);
  if (!match || match[0] !== name) return null;
  const [, year, month, day, hour, minute, second] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : null;
}

// A dump is kept while any tier still claims it. Representatives are chosen
// among all dumps, not per age window, so a dump that represents its week or
// month keeps that role as it ages and is never deleted by a younger tier.
// The windows bound the counts: about 5 weekly and 12 monthly survivors.
export function planRetention(names: string[], now: Date) {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid retention clock");
  const reasons = new Map<string, string>();
  const dated = names.flatMap(name => {
    const time = parseDumpTimestamp(name);
    if (time !== null) return [{ name, time }];
    reasons.set(name, "unrecognized name");
    return [];
  }).sort((a, b) => a.time - b.time);

  const earliestInWeek = new Map<number, string>();
  const earliestInMonth = new Map<string, string>();
  for (const { name, time } of dated) {
    // Monday is day zero in each ISO week.
    const monday = Math.floor(time / DAY) - (new Date(time).getUTCDay() + 6) % 7;
    if (!earliestInWeek.has(monday)) earliestInWeek.set(monday, name);
    const month = new Date(time).toISOString().slice(0, 7);
    if (!earliestInMonth.has(month)) earliestInMonth.set(month, name);
  }
  const weekly = new Set(earliestInWeek.values());
  const monthly = new Set(earliestInMonth.values());
  for (const { name, time } of dated) {
    const age = (now.getTime() - time) / DAY;
    if (age <= DAILY_DAYS) reasons.set(name, `last ${DAILY_DAYS} days or newer`);
    else if (age <= MONTHLY_DAYS && monthly.has(name)) reasons.set(name, "earliest in calendar month");
    else if (age <= WEEKLY_DAYS && weekly.has(name)) reasons.set(name, "earliest in ISO week");
  }
  const newest = dated.at(-1);
  if (newest) reasons.set(newest.name, "newest dump");
  return {
    keep: Array.from(reasons, ([name, reason]) => ({ name, reason })),
    delete: names.filter(name => !reasons.has(name)),
  };
}
