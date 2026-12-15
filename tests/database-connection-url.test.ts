import { withDatabaseConnectionLimit } from "../src/database/connectionUrl";

describe("withDatabaseConnectionLimit", () => {
  it("adds a bounded pool size when none is configured", () => {
    const result = new URL(withDatabaseConnectionLimit("postgresql://user:pass@host:5432/db"));
    expect(result.searchParams.get("connection_limit")).toBe("3");
  });

  it("preserves existing query parameters", () => {
    const result = new URL(withDatabaseConnectionLimit("postgresql://user:pass@host:5432/db?sslmode=require&pgbouncer=true"));
    expect(result.searchParams.get("sslmode")).toBe("require");
    expect(result.searchParams.get("pgbouncer")).toBe("true");
    expect(result.searchParams.get("connection_limit")).toBe("3");
  });

  it("caps a larger configured pool without increasing a smaller one", () => {
    expect(new URL(withDatabaseConnectionLimit("postgresql://u:p@h/db?connection_limit=15")).searchParams.get("connection_limit")).toBe("3");
    expect(new URL(withDatabaseConnectionLimit("postgresql://u:p@h/db?connection_limit=2")).searchParams.get("connection_limit")).toBe("2");
  });

  it("rejects an invalid cap", () => {
    expect(() => withDatabaseConnectionLimit("postgresql://u:p@h/db", 0)).toThrow("positive integer");
  });
});
