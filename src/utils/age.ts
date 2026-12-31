export type AccountAgeGroup = "UNDER_16" | "AGE_16_17" | "AGE_18_PLUS";

function calendarDate(now: Date, timeZone = "UTC") {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  }
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((item) => item.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day") };
}

/** Parse a date-only DOB without timezone shifts and reject impossible/future dates. */
export function parseDateOfBirth(value: unknown, today = new Date(), timeZone = "UTC"): Date | null {
  if (typeof value !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dob = new Date(Date.UTC(year, month - 1, day));
  if (dob.getUTCFullYear() !== year || dob.getUTCMonth() !== month - 1 || dob.getUTCDate() !== day) return null;
  const current = calendarDate(today, timeZone);
  const currentDate = Date.UTC(current.year, current.month - 1, current.day);
  if (dob.getTime() > currentDate) return null;
  return dob;
}

export function calculateAge(dateOfBirth: Date, today = new Date(), timeZone = "UTC"): number {
  const current = calendarDate(today, timeZone);
  let age = current.year - dateOfBirth.getUTCFullYear();
  const beforeBirthday = current.month < dateOfBirth.getUTCMonth() + 1
    || (current.month === dateOfBirth.getUTCMonth() + 1 && current.day < dateOfBirth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

export function getAgeGroup(age: number): AccountAgeGroup {
  return age < 16 ? "UNDER_16" : age < 18 ? "AGE_16_17" : "AGE_18_PLUS";
}

export function getCurrentAge(dateOfBirth: Date, today = new Date(), timeZone = "UTC") {
  const age = calculateAge(dateOfBirth, today, timeZone);
  return { age, ageGroup: getAgeGroup(age) };
}
