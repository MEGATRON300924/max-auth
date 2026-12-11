import { isReservedSystemUsername, normalizeUsername } from "../src/security/reservedUsernames";

describe("reserved system usernames", () => {
  it.each(["max", "MAX", "Max", " mAx "])("reserves %s case-insensitively", (value) => {
    expect(isReservedSystemUsername(value)).toBe(true);
  });

  it("does not reserve unrelated usernames", () => {
    expect(isReservedSystemUsername("maxwell")).toBe(false);
    expect(isReservedSystemUsername("max1")).toBe(false);
    expect(isReservedSystemUsername("max2")).toBe(false);
  });

  it("normalizes Unicode compatibility forms and whitespace", () => {
    expect(normalizeUsername(" MAX ")).toBe("max");
  });
});
