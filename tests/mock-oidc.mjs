import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";

const issuer = "https://oidc-proxy/";
const client = "kosmos-fixture";
const keyId = "fixture-key";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const signingKey = { ...publicKey.export({ format: "jwk" }), kid: keyId, use: "sig", alg: "RS256" };
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/.well-known/openid-configuration") {
    res.end(JSON.stringify({ issuer, authorization_endpoint: issuer + "authorize", token_endpoint: issuer + "token",
      jwks_uri: issuer + "keys", response_types_supported: ["code"], subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"] }));
    return;
  }
  if (req.url === "/keys") { res.end(JSON.stringify({ keys: [signingKey] })); return; }
  if (req.url !== "/token" || req.method !== "POST") { res.statusCode = 404; res.end("{}"); return; }
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    const { nonce, challenge, redirect, access } = JSON.parse(Buffer.from(form.get("code"), "base64url"));
    const digest = createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
    if (!nonce || !challenge || digest !== challenge || form.get("redirect_uri") !== redirect ||
        form.get("client_id") !== client || form.get("client_secret") !== "oidc-test-fixture-only" ||
        form.get("grant_type") !== "authorization_code") throw new Error("Invalid fixture exchange");
    const now = Math.floor(Date.now() / 1000);
    const header = encode({ alg: "RS256", typ: "JWT", kid: keyId });
    const payload = encode({ sub: "fixture-" + access, iss: issuer, aud: client, iat: now, exp: now + 300, nonce,
      preferred_username: "oidc-" + access, groups: access === "allow" ? ["fixture-viewers"] : ["unmapped"],
      acr: "fixture-mfa", amr: ["pwd", "otp"], device_name: "fixture-workstation" });
    const input = header + "." + payload;
    const signature = sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
    res.end(JSON.stringify({ id_token: input + "." + signature, token_type: "Bearer", access_token: "fixture-access-token", expires_in: 300 }));
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "invalid_grant" }));
  }
}).listen(3000, "0.0.0.0");
