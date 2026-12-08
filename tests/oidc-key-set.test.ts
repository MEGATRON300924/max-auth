import { generateKeyPairSync, createPublicKey, createPrivateKey, sign, verify } from "node:crypto";
import { buildOidcJwks } from "../src/security/oidcKeySet";

function pair() {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

describe("OIDC JWKS key-set contract", () => {
  it("publishes the active RSA signing key with the configured kid and RS256 metadata", () => {
    const active = pair();
    const jwks = buildOidcJwks(active.publicKey, "active-2026");
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]).toMatchObject({ kty: "RSA", use: "sig", alg: "RS256", kid: "active-2026" });
    expect(jwks.keys[0].n).toBeTruthy();
    expect(jwks.keys[0].e).toBeTruthy();
  });

  it("publishes retiring public keys alongside the active key without changing the active key", () => {
    const active = pair();
    const retiring = pair();
    const jwks = buildOidcJwks(active.publicKey, "active", JSON.stringify([{ kid: "retiring", pem: retiring.publicKey }]));
    expect(jwks.keys.map((key) => key.kid)).toEqual(["active", "retiring"]);
    expect(jwks.keys[0].n).toBe((createPublicKey(active.publicKey).export({ format: "jwk" }) as { n?: string }).n);
    expect(jwks.keys[1].n).toBe((createPublicKey(retiring.publicKey).export({ format: "jwk" }) as { n?: string }).n);
  });

  it("retains the ability to verify tokens signed by an old private key while it is published", () => {
    const old = pair();
    const signature = sign("RSA-SHA256", Buffer.from("existing-token-payload"), createPrivateKey(old.privateKey));
    const jwks = buildOidcJwks(pair().publicKey, "active", JSON.stringify([{ kid: "old-key", pem: old.publicKey }]));
    const oldJwk = jwks.keys.find((key) => key.kid === "old-key")!;
    const oldPublic = createPublicKey({ key: { kty: oldJwk.kty, n: oldJwk.n, e: oldJwk.e }, format: "jwk" });
    expect(verify("RSA-SHA256", Buffer.from("existing-token-payload"), oldPublic, signature)).toBe(true);
  });

  it("rejects malformed previous-key configuration and duplicate key IDs", () => {
    const active = pair();
    expect(() => buildOidcJwks(active.publicKey, "active", "not-json")).toThrow("valid JSON");
    expect(() => buildOidcJwks(active.publicKey, "active", JSON.stringify([{ kid: "active", pem: active.publicKey }]))).toThrow("unique");
  });

  it("rejects non-RSA retiring keys", () => {
    const active = pair();
    const ed = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    expect(() => buildOidcJwks(active.publicKey, "active", JSON.stringify([{ kid: "old", pem: ed.publicKey }]))).toThrow("RSA");
  });
});
