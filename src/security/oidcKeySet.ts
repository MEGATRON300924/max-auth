import { createPublicKey } from "node:crypto";

export interface PreviousOidcPublicKey {
  kid: string;
  pem: string;
}

function publicJwk(pem: string, kid: string) {
  if (!kid || kid.length > 128) throw new Error("OIDC public key id is invalid.");
  const key = createPublicKey(pem.replace(/\\n/g, "\n").trim());
  if (key.asymmetricKeyType !== "rsa") throw new Error("OIDC signing keys must be RSA.");
  const jwk = key.export({ format: "jwk" });
  if (!jwk.n || !jwk.e) throw new Error("OIDC RSA public key is incomplete.");
  return { kty: "RSA", use: "sig", alg: "RS256", kid, n: jwk.n, e: jwk.e };
}

/**
 * Builds a JWKS containing the active public key and optional retiring keys.
 * Retiring keys are verification-only: signing continues to use the active
 * OIDC_PRIVATE_KEY and OIDC_KEY_ID.
 */
export function buildOidcJwks(
  activePublicKeyPem: string,
  activeKid: string,
  previousKeysJson = "",
) {
  if (!activePublicKeyPem) throw new Error("OIDC public key is not configured.");
  const keys = [publicJwk(activePublicKeyPem, activeKid)];
  if (previousKeysJson.trim()) {
    let previous: unknown;
    try {
      previous = JSON.parse(previousKeysJson);
    } catch {
      throw new Error("OIDC_PREVIOUS_PUBLIC_KEYS must be valid JSON.");
    }
    if (!Array.isArray(previous)) throw new Error("OIDC_PREVIOUS_PUBLIC_KEYS must be a JSON array.");
    for (const item of previous as PreviousOidcPublicKey[]) {
      if (!item || typeof item.kid !== "string" || typeof item.pem !== "string" || !item.pem.trim()) {
        throw new Error("Each previous OIDC public key must contain a kid and PEM value.");
      }
      if (keys.some((key) => key.kid === item.kid)) {
        throw new Error("OIDC key IDs must be unique.");
      }
      keys.push(publicJwk(item.pem, item.kid));
    }
  }
  return { keys };
}
