export class Client {
  #cookies = new Map();
  constructor(origin) { this.origin = origin.replace(/\/$/, ""); }
  async request(path, { method = "GET", body, key, expected = 200, csrf = true, headers = {}, text = false } = {}) {
    if (method !== "GET" && !key && csrf) {
      const token = await this.request("/auth/csrf");
      headers["X-CSRF-Token"] = token.token;
    }
    const response = await fetch(this.origin + "/api/v1" + path, {
      method, redirect: "manual", headers: {
        Cookie: [...this.#cookies].map(([k, v]) => k + "=" + v).join("; "),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(key ? { "X-Ingestion-Key": key } : {}), ...headers,
      }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(";", 1)[0], separator = pair.indexOf("=");
      const name = pair.slice(0, separator), value = pair.slice(separator + 1);
      if (value) this.#cookies.set(name, value); else this.#cookies.delete(name);
    }
    if (response.status !== expected) throw new Error(`${method} ${path}: HTTP ${response.status}, expected ${expected}`);
    if (text) return response.text();
    return response.headers.get("content-type")?.includes("application/json") ? response.json() : undefined;
  }
  async login(username, password, deviceName, expected = 204, headers) {
    return this.request("/auth/login", { method: "POST", body: { username, password, deviceName }, expected, headers });
  }
}

export async function eventually(fn, timeout = 25000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= end) throw new Error("Timed out waiting for the expected state");
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}
