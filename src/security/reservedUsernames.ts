/**
 * Usernames reserved for MAX-owned system identities and future first-party
 * services. These names are unavailable to ordinary account registrations.
 */
const RESERVED_SYSTEM_USERNAMES = new Set(["max"]);

export function normalizeUsername(value: string): string {
  return value.trim().normalize("NFKC").toLowerCase();
}

export function isReservedSystemUsername(value: string): boolean {
  return RESERVED_SYSTEM_USERNAMES.has(normalizeUsername(value));
}
