type IntegrationGrant = { id: string; permissions?: readonly string[] };

const GOOGLE_IDENTITY_SCOPES = [
  "openid",
  "email",
  "profile"
] as const;

/**
 * Derive the Google OAuth scope set from MAX Auth's resolved integration
 * permissions. The browser must not receive write-capable Google scopes just
 * because another Google product is connected under the same account.
 */
export function buildGoogleScopes(integrations: readonly IntegrationGrant[]): string[] {
  const scopes = new Set<string>(GOOGLE_IDENTITY_SCOPES);
  const has = (id: string, permission: string) =>
    integrations.some((item) => item.id === id && item.permissions?.includes(permission));
  const canWrite = (id: string) => has(id, "WRITE") || has(id, "EXECUTE");

  if (has("google_drive", "READ")) scopes.add(canWrite("google_drive")
    ? "https://www.googleapis.com/auth/drive"
    : "https://www.googleapis.com/auth/drive.readonly");

  if (has("google_docs", "READ")) scopes.add(canWrite("google_docs")
    ? "https://www.googleapis.com/auth/documents"
    : "https://www.googleapis.com/auth/documents.readonly");

  if (has("google_sheets", "READ")) scopes.add(canWrite("google_sheets")
    ? "https://www.googleapis.com/auth/spreadsheets"
    : "https://www.googleapis.com/auth/spreadsheets.readonly");

  if (has("google_slides", "READ")) scopes.add(canWrite("google_slides")
    ? "https://www.googleapis.com/auth/presentations"
    : "https://www.googleapis.com/auth/presentations.readonly");

  if (has("google_calendar", "READ")) {
    scopes.add("https://www.googleapis.com/auth/calendar.calendarlist.readonly");
    scopes.add(canWrite("google_calendar")
      ? "https://www.googleapis.com/auth/calendar.events"
      : "https://www.googleapis.com/auth/calendar.events.readonly");
  }

  if (has("google_tasks", "READ")) scopes.add(canWrite("google_tasks")
    ? "https://www.googleapis.com/auth/tasks"
    : "https://www.googleapis.com/auth/tasks.readonly");

  if (has("google_contacts", "READ")) {
    scopes.add("https://www.googleapis.com/auth/contacts.readonly");
  }

  if (has("gmail", "READ")) {
    scopes.add(has("gmail", "WRITE") || has("gmail", "EXECUTE")
      ? "https://www.googleapis.com/auth/gmail.modify"
      : "https://www.googleapis.com/auth/gmail.readonly");
  }
  if (has("gmail", "EXECUTE")) {
    scopes.add("https://www.googleapis.com/auth/gmail.send");
  }

  if (has("youtube", "READ")) {
    scopes.add("https://www.googleapis.com/auth/youtube.readonly");
  }

  return [...scopes];
}
