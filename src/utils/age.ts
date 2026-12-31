export type AccountAgeGroup = "UNDER_16" | "AGE_16_17" | "AGE_18_PLUS";

/** Parse a date-only DOB without timezone shifts and reject impossible/future dates. */
export function parseDateOfBirth(value: unknown, today = new Date()): Date | null {
  if (typeof value !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dob = new Date(Date.UTC(year, month - 1, day));
  if (dob.getUTCFullYear() !== year || dob.getUTCMonth() !== month - 1 || dob.getUTCDate() !== day) return null;
  const currentDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  if (dob.getTime() > currentDate.getTime()) return null;
  return dob;
}

export function calculateAge(dateOfBirth: Date, today = new Date()): number {
  let age = today.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const beforeBirthday = today.getUTCMonth() < dateOfBirth.getUTCMonth()
    || (today.getUTCMonth() === dateOfBirth.getUTCMonth() && today.getUTCDate() < dateOfBirth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

export function getAgeGroup(age: number): AccountAgeGroup {
  return age < 16 ? "UNDER_16" : age < 18 ? "AGE_16_17" : "AGE_18_PLUS";
}

export function getCurrentAge(dateOfBirth: Date, today = new Date()) {
  const age = calculateAge(dateOfBirth, today);
  return { age, ageGroup: getAgeGroup(age) };
}
