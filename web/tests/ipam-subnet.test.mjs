import test from "node:test";
import assert from "node:assert/strict";
import { parseIpv4Cidr } from "../components/kosmos/noc-ipam-model.ts";

test("parseIpv4Cidr computes network, broadcast, mask, and usable host counts", () => {
  const s24 = parseIpv4Cidr("10.20.100.42/24");
  assert.ok(s24);
  assert.equal(s24.normalized, "10.20.100.0/24");
  assert.equal(s24.network, "10.20.100.0");
  assert.equal(s24.broadcast, "10.20.100.255");
  assert.equal(s24.netmask, "255.255.255.0");
  assert.equal(s24.firstUsable, "10.20.100.1");
  assert.equal(s24.lastUsable, "10.20.100.254");
  assert.equal(s24.usableCount, 254);

  const s26 = parseIpv4Cidr("192.168.1.70/26");
  assert.ok(s26);
  assert.equal(s26.normalized, "192.168.1.64/26");
  assert.equal(s26.usableCount, 62);

  assert.equal(parseIpv4Cidr("10.0.0.0/8"), null);
  assert.equal(parseIpv4Cidr("not-a-cidr"), null);
});
