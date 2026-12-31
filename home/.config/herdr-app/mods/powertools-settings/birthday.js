// The birthday field: saved as "MM-DD", shown and typed with the month's name, so nobody has to know
// whether the day or the month comes first. Pure.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function showBirthday(saved) {
  const [, month, day] = /^(\d\d)-(\d\d)$/.exec(saved ?? "") ?? [];
  return MONTHS[month - 1] ? `${Number(day)} ${MONTHS[month - 1]}` : "";
}

// "17 May", "May 17" or "17th of may" as "05-17", an empty field as "", anything else as null.
export function readBirthday(text) {
  if (!text.trim()) return "";
  const numbers = text.match(/\d+/g) ?? [], words = (text.toLowerCase().match(/[a-z]+/g) ?? []).filter(word => word.length >= 3);
  const month = MONTHS.findIndex(name => words.length === 1 && name.toLowerCase().startsWith(words[0])), day = Number(numbers[0]);
  if (month < 0 || numbers.length !== 1 || day < 1 || day > DAYS[month]) return null;
  return [month + 1, day].map(n => String(n).padStart(2, "0")).join("-");
}
