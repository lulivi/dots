// Which goodie is on for a date. Pure. A goodie's `on` is { length, starts(year) }: how many days it
// lasts and the days it starts in a year, as day numbers.

const number = (year, month, day) => Math.round(Date.UTC(year, month - 1, day) / 864e5);

// The same day each year. It can run over New Year.
export const yearly = (month, day, length = 1) => ({ length, starts: year => [number(year, month, day)] });

// The nth day of the year.
export const yearDay = n => ({ length: 1, starts: year => [number(year, 1, n)] });

// February 29, in the years that have one.
export const leapDay = { length: 1, starts: year => new Date(Date.UTC(year, 1, 29)).getUTCDate() === 29 ? [number(year, 2, 29)] : [] };

// Every Friday the 13th.
export const friday13 = { length: 1, starts: year => Array.from({ length: 12 }, (_, i) => i + 1)
  .filter(month => new Date(Date.UTC(year, month - 1, 13)).getUTCDay() === 5).map(month => number(year, month, 13)) };

// The last Friday of a month.
export const lastFriday = month => ({ length: 1, starts: year => {
  const end = new Date(Date.UTC(year, month, 0));
  return [number(year, month, end.getUTCDate() - (end.getUTCDay() + 2) % 7)];
} });

// A holiday that follows another calendar: its first days, as "2027-02-06".
export const moving = (length, ...days) => {
  const list = days.map(day => day.split("-").map(Number));
  return { length, starts: year => list.filter(([y]) => y === year).map(([y, m, d]) => number(y, m, d)) };
};

// Easter Sunday, in the Western churches (Butcher's rule) and the Orthodox ones (Meeus's Julian rule,
// 13 days later in our calendar until 2099).
function western(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return number(year, Math.floor(n / 31), n % 31 + 1);
}
function orthodox(year) {
  const d = (19 * (year % 19) + 15) % 30, e = (2 * (year % 4) + 4 * (year % 7) - d + 34) % 7;
  return number(year, Math.floor((d + e + 114) / 31), (d + e + 114) % 31 + 1) + 13;
}
export const easter = length => ({ length, starts: year => [western(year), orthodox(year)] });

// Which day of it a date is, from 1, else 0.
function nth({ length, starts }, date) {
  const year = date.getFullYear(), day = number(year, date.getMonth() + 1, date.getDate());
  for (const start of [...starts(year - 1), ...starts(year)]) {
    if (day >= start && day < start + length) return day - start + 1;
  }
  return 0;
}

// The goodie of a date and which of its days it is, else null. A goodie of a single day goes before
// longer ones. The others take turns, by the day of the month and their order in the list.
export function today(goodies, date) {
  const on = goodies.map(goodie => ({ goodie, day: nth(goodie.on, date) })).filter(o => o.day);
  const single = on.filter(o => o.goodie.on.length === 1), turns = single.length ? single : on;
  return turns[date.getDate() % turns.length] ?? null;
}
