import { createPrivateKey, createPublicKey } from "node:crypto";

function normalizePem(value: string): string {
  return value.replace(/\\n/g, "\n").trim();
}

/**
 * Ensures the configured OIDC public key is the public component of the
 * configured private signing key. The comparison uses public JWK parameters
 * only; private key material is never returned or logged.
 */
export function assertOidcKeyPairMatches(privateKeyPem: string, publicKeyPem: string): void {
  const privateKey = createPrivateKey(normalizePem(privateKeyPem));
  const configuredPublicKey = createPublicKey(normalizePem(publicKeyPem));
  const derivedPublicKey = createPublicKey(privateKey);

  if (derivedPublicKey.asymmetricKeyType !== "rsa" || configuredPublicKey.asymmetricKeyType !== "rsa") {
    throw new Error("OIDC signing keys must be RSA keys.");
  }

  const derivedJwk = derivedPublicKey.export({ format: "jwk" });
  const configuredJwk = configuredPublicKey.export({ format: "jwk" });

  if (derivedJwk.kty !== configuredJwk.kty ||
      derivedJwk.n !== configuredJwk.n ||
      derivedJwk.e !== configuredJwk.e) {
    throw new Error("OIDC_PUBLIC_KEY does not match OIDC_PRIVATE_KEY.");
  }
}
