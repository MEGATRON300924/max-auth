export function resolveCookieDomain(configured: string | undefined, isLocalApp: boolean, isProduction: boolean): string {
  const defaultDomain = isLocalApp ? "localhost" : "max-ai.name.ng";
  const domain = configured && !(configured.toLowerCase() === "localhost" && !isLocalApp)
    ? configured
    : defaultDomain;

  // MAX browser sessions are shared across auth.max-ai.name.ng,
  // chat.max-ai.name.ng and ai.max-ai.name.ng. A host-only or narrower
  // production cookie silently breaks refresh after the in-memory token is
  // lost on reload, so fail startup instead of creating an intermittent login.
  const normalized = domain.trim().toLowerCase().replace(/^\.+/, "");
  if (isProduction && normalized !== "max-ai.name.ng") {
    throw new Error("Production COOKIE_DOMAIN must be max-ai.name.ng (or .max-ai.name.ng) so MAX ecosystem browser sessions work across subdomains.");
  }
  return domain;
}
