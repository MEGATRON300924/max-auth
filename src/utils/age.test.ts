import { calculateAge, getAgeGroup, getCurrentAge, parseDateOfBirth } from "./age";

describe("MAX Auth date-of-birth age calculation", () => {
  const today = new Date("2026-12-31T12:00:00.000Z");

  it("rejects malformed, impossible, and future date-only values", () => {
    expect(parseDateOfBirth("2026-02-29", today)).toBeNull();
    expect(parseDateOfBirth("2027-01-01", today)).toBeNull();
    expect(parseDateOfBirth("31-12-2009", today)).toBeNull();
    expect(parseDateOfBirth("2009-13-01", today)).toBeNull();
  });

  it("calculates age before and on the birthday", () => {
    const dob = parseDateOfBirth("2010-12-31", today)!;
    expect(calculateAge(dob, new Date("2026-12-30T23:59:59.000Z"))).toBe(15);
    expect(calculateAge(dob, today)).toBe(16);
  });

  it("automatically moves users across age groups on birthdays", () => {
    const dob = parseDateOfBirth("2009-08-24", today)!;
    expect(getCurrentAge(dob, new Date("2026-08-23T12:00:00.000Z"))).toEqual({ age: 16, ageGroup: "AGE_16_17" });
    expect(getCurrentAge(dob, new Date("2026-08-24T00:00:00.000Z"))).toEqual({ age: 17, ageGroup: "AGE_16_17" });
    expect(getCurrentAge(dob, new Date("2027-08-24T00:00:00.000Z"))).toEqual({ age: 18, ageGroup: "AGE_18_PLUS" });
  });

  it("handles leap-day dates without timezone parsing shifts", () => {
    const dob = parseDateOfBirth("2008-02-29", today)!;
    expect(calculateAge(dob, new Date("2026-02-28T12:00:00.000Z"))).toBe(17);
    expect(calculateAge(dob, new Date("2026-03-01T00:00:00.000Z"))).toBe(18);
  });

  it("maps age thresholds consistently", () => {
    expect(getAgeGroup(15)).toBe("UNDER_16");
    expect(getAgeGroup(16)).toBe("AGE_16_17");
    expect(getAgeGroup(17)).toBe("AGE_16_17");
    expect(getAgeGroup(18)).toBe("AGE_18_PLUS");
  });
  it("uses the account timezone at the birthday boundary", () => {
    const instant = new Date("2026-12-30T23:30:00.000Z");
    const dob = parseDateOfBirth("2008-12-31", instant, "Africa/Lagos")!;
    expect(dob).not.toBeNull();
    expect(calculateAge(dob, instant, "Africa/Lagos")).toBe(18);
    expect(calculateAge(dob, instant, "UTC")).toBe(17);
  });
});
