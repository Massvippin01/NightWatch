import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import * as http from "node:http";

export interface HttpResponseCookie {
  status: number;
  body: any;
  cookies: Record<string, string>;
}

export class CookieJar {
  private map = new Map<string, string>();

  updateFromHeaders(setCookie: string[] | string | undefined): void {
    const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
    for (const raw of arr) {
      const first = raw.split(";")[0];
      const eq = first.indexOf("=");
      if (eq === -1) continue;
      const k = first.slice(0, eq).trim();
      const v = decodeURIComponent(first.slice(eq + 1).trim());
      if (!v) this.map.delete(k);
      else this.map.set(k, v);
    }
  }

  getCsrf(): string {
    return this.map.get("parachute_csrf") || "";
  }

  toCookieHeader(): string {
    return Array.from(this.map.entries())
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join("; ");
  }
}

export function httpWithJar(
  port: number,
  method: string,
  reqPath: string,
  options: {
    jar?: CookieJar;
    key?: string;
    body?: any;
    headers?: Record<string, string>;
    origin?: string;
  } = {}
): Promise<HttpResponseCookie> {
  return new Promise((resolve, reject) => {
    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const cookieStr = options.jar ? options.jar.toCookieHeader() : "";
    const csrf = options.jar ? options.jar.getCsrf() : "";
    const origin = options.origin || `http://localhost:${port}`;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method,
        headers: {
          Host: `localhost:${port}`,
          Origin: origin,
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(payload)),
              }
            : {}),
          ...(cookieStr ? { Cookie: cookieStr } : {}),
          ...(csrf && method !== "GET" ? { "x-parachute-csrf": csrf } : {}),
          ...(options.key ? { "x-parachute-key": options.key } : {}),
          ...(options.headers || {}),
        },
      },
      (res) => {
        if (options.jar) {
          options.jar.updateFromHeaders(res.headers["set-cookie"]);
        }
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          const out: Record<string, string> = {};
          const sc = res.headers["set-cookie"];
          for (const raw of Array.isArray(sc) ? sc : sc ? [sc] : []) {
            const first = raw.split(";")[0];
            const eq = first.indexOf("=");
            if (eq !== -1) out[first.slice(0, eq).trim()] = decodeURIComponent(first.slice(eq + 1).trim());
          }
          resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null, cookies: out });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function encodeCborBstr(buf: Buffer): Buffer {
  if (buf.length < 24) return Buffer.concat([Buffer.from([0x40 + buf.length]), buf]);
  if (buf.length < 256) return Buffer.concat([Buffer.from([0x58, buf.length]), buf]);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(buf.length, 0);
  return Buffer.concat([Buffer.from([0x59]), len, buf]);
}

function encodeCborTstr(s: string): Buffer {
  const b = Buffer.from(s, "utf8");
  return Buffer.concat([Buffer.from([0x60 + b.length]), b]);
}

function buildP256CosePublicKey(publicKey: crypto.KeyObject): Buffer {
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const xBuf = Buffer.from(jwk.x, "base64url");
  const yBuf = Buffer.from(jwk.y, "base64url");
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]),
    encodeCborBstr(xBuf),
    Buffer.from([0x22]),
    encodeCborBstr(yBuf),
  ]);
}

export class VirtualNodePasskey {
  readonly credId: Buffer;
  readonly credIdB64: string;
  readonly privateKey: crypto.KeyObject;
  readonly publicKey: crypto.KeyObject;
  counter = 1;

  constructor() {
    this.credId = crypto.randomBytes(16);
    this.credIdB64 = this.credId.toString("base64url");
    const kp = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = kp.privateKey;
    this.publicKey = kp.publicKey;
  }

  async registerOverHttp(port: number, jar: CookieJar, origin = `http://localhost:${port}`, rpId = "localhost") {
    const optRes = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/register/options", {
      jar,
      origin,
      body: {},
    });
    if (optRes.status !== 200) {
      throw new Error(`register/options failed: ${optRes.status} ${JSON.stringify(optRes.body)}`);
    }
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: "webauthn.create",
        challenge: optRes.body.options.challenge,
        origin,
        crossOrigin: false,
      }),
      "utf8"
    );
    const rpIdHash = crypto.createHash("sha256").update(rpId, "utf8").digest();
    const flags = Buffer.from([0x45]); // UP | UV | AT
    const signCount = Buffer.alloc(4);
    signCount.writeUInt32BE(this.counter++, 0);
    const aaguid = Buffer.alloc(16, 0);
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(this.credId.length, 0);
    const cosePub = buildP256CosePublicKey(this.publicKey);
    const authData = Buffer.concat([rpIdHash, flags, signCount, aaguid, credLen, this.credId, cosePub]);

    const attestationObject = Buffer.concat([
      Buffer.from([0xa3]),
      encodeCborTstr("fmt"),
      encodeCborTstr("none"),
      encodeCborTstr("attStmt"),
      Buffer.from([0xa0]),
      encodeCborTstr("authData"),
      encodeCborBstr(authData),
    ]);

    const verRes = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/register/verify", {
      jar,
      origin,
      body: {
        challengeId: optRes.body.challengeId,
        name: "Test Hardware Key",
        response: {
          id: this.credIdB64,
          rawId: this.credIdB64,
          type: "public-key",
          clientExtensionResults: {},
          response: {
            clientDataJSON: clientDataJSON.toString("base64url"),
            attestationObject: attestationObject.toString("base64url"),
            transports: ["internal"],
          },
        },
      },
    });
    if (verRes.status !== 200) {
      throw new Error(`register/verify failed: ${verRes.status} ${JSON.stringify(verRes.body)}`);
    }
    return verRes.body;
  }

  signChallenge(challenge: string, origin: string, rpId = "localhost", userId = "user") {
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge,
        origin,
        crossOrigin: false,
      }),
      "utf8"
    );
    const rpIdHash = crypto.createHash("sha256").update(rpId, "utf8").digest();
    const flags = Buffer.from([0x05]); // UP | UV
    const signCount = Buffer.alloc(4);
    signCount.writeUInt32BE(this.counter++, 0);
    const authData = Buffer.concat([rpIdHash, flags, signCount]);
    const clientDataHash = crypto.createHash("sha256").update(clientDataJSON).digest();
    const sigBase = Buffer.concat([authData, clientDataHash]);
    const signature = crypto.sign("sha256", sigBase, this.privateKey);

    return {
      id: this.credIdB64,
      rawId: this.credIdB64,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        authenticatorData: authData.toString("base64url"),
        clientDataJSON: clientDataJSON.toString("base64url"),
        signature: signature.toString("base64url"),
        userHandle: Buffer.from(userId, "utf8").toString("base64url"),
      },
    };
  }
}

export async function bootstrapAndRegisterPasskey(
  port: number,
  username = "alice",
  password = "super-secret-password"
): Promise<{ jar: CookieJar; passkey: VirtualNodePasskey; user: any }> {
  const jar = new CookieJar();
  const res = await httpWithJar(port, "POST", "/api/parachute/auth/bootstrap", {
    jar,
    body: { username, displayName: username, password },
  });
  if (res.status !== 201) {
    throw new Error(`Bootstrap failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const passkey = new VirtualNodePasskey();
  await passkey.registerOverHttp(port, jar);
  return { jar, passkey, user: res.body.user };
}

describe("VirtualNodePasskey signer sanity check", () => {
  it("generates P-256 COSE keys and WebAuthn assertions", () => {
    const kp = new VirtualNodePasskey();
    const assertion = kp.signChallenge("test-challenge", "http://localhost:3001");
    expect(assertion.type).toBe("public-key");
    expect(assertion.response.signature.length).toBeGreaterThan(20);
  });
});
