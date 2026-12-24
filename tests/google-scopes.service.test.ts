import { buildGoogleScopes } from "../src/services/googleScopes.service";

const scope = (name: string) => "https://www.googleapis.com/auth/" + name;

describe("Google OAuth scope minimisation", () => {
  it("requests read-only scopes for integrations with BASIC access", () => {
    const scopes = buildGoogleScopes([
      { id: "google_drive", permissions: ["READ"] },
      { id: "google_docs", permissions: ["READ"] },
      { id: "google_calendar", permissions: ["READ"] },
      { id: "google_tasks", permissions: ["READ"] },
      { id: "google_contacts", permissions: ["READ"] },
      { id: "youtube", permissions: ["READ"] }
    ]);

    expect(scopes).toEqual(expect.arrayContaining([
      "openid", "email", "profile",
      scope("drive.readonly"),
      scope("documents.readonly"),
      scope("calendar.calendarlist.readonly"),
      scope("calendar.events.readonly"),
      scope("tasks.readonly"),
      scope("contacts.readonly"),
      scope("youtube.readonly")
    ]));
    expect(scopes).not.toContain(scope("drive"));
    expect(scopes).not.toContain(scope("documents"));
    expect(scopes).not.toContain(scope("calendar.events"));
    expect(scopes).not.toContain(scope("tasks"));
    expect(scopes).not.toContain(scope("gmail.modify"));
    expect(scopes).not.toContain(scope("gmail.send"));
  });

  it("requests write and send scopes only when the resolved plan grants those actions", () => {
    const scopes = buildGoogleScopes([
      { id: "google_drive", permissions: ["READ", "WRITE", "EXECUTE"] },
      { id: "google_docs", permissions: ["READ", "WRITE"] },
      { id: "google_sheets", permissions: ["READ", "WRITE"] },
      { id: "google_slides", permissions: ["READ", "WRITE"] },
      { id: "google_calendar", permissions: ["READ", "WRITE", "EXECUTE"] },
      { id: "google_tasks", permissions: ["READ", "WRITE", "EXECUTE"] },
      { id: "gmail", permissions: ["READ", "WRITE", "EXECUTE"] }
    ]);

    expect(scopes).toEqual(expect.arrayContaining([
      scope("drive"),
      scope("documents"),
      scope("spreadsheets"),
      scope("presentations"),
      scope("calendar.events"),
      scope("tasks"),
      scope("gmail.modify"),
      scope("gmail.send")
    ]));
    expect(scopes).not.toContain(scope("drive.readonly"));
    expect(scopes).not.toContain(scope("gmail.readonly"));
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it("requests no provider scopes when no Google integration is entitled", () => {
    expect(buildGoogleScopes([])).toEqual(["openid", "email", "profile"]);
  });
});
