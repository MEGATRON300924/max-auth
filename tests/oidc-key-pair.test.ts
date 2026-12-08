import { generateKeyPairSync } from "node:crypto";
import { assertOidcKeyPairMatches } from "../src/security/oidcKeyPair";

function createRsaPair() {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

describe("OIDC signing key pair validation", () => {
  it("accepts a matching RSA private and public key", () => {
    const pair = createRsaPair();
    expect(() => assertOidcKeyPairMatches(pair.privateKey, pair.publicKey)).not.toThrow();
  });

  it("accepts matching PEM values with escaped newlines", () => {
    const pair = createRsaPair();
    const escapedPrivate = pair.privateKey.replace(/\n/g, "\\n");
    const escapedPublic = pair.publicKey.replace(/\n/g, "\\n");
    expect(() => assertOidcKeyPairMatches(escapedPrivate, escapedPublic)).not.toThrow();
  });

  it("rejects a public key belonging to a different private key", () => {
    const first = createRsaPair();
    const second = createRsaPair();
    expect(() => assertOidcKeyPairMatches(first.privateKey, second.publicKey))
      .toThrow("OIDC_PUBLIC_KEY does not match OIDC_PRIVATE_KEY.");
  });

  it("rejects non-RSA keys", () => {
    const pair = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    expect(() => assertOidcKeyPairMatches(pair.privateKey, pair.publicKey))
      .toThrow("OIDC signing keys must be RSA keys.");
  });
});
