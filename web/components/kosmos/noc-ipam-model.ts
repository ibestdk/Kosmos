export type ParsedCidr = {
  valid: boolean;
  normalized: string;
  network: string;
  broadcast: string;
  netmask: string;
  firstUsable: string;
  lastUsable: string;
  totalAddresses: number;
  usableCount: number;
  prefix: number;
};

function toUint(octets: number[]): number {
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
}

function fromUint(n: number): string {
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

export function parseIpv4Cidr(raw: string): ParsedCidr | null {
  const parts = raw.trim().split("/");
  if (parts.length !== 2) return null;
  const prefix = Number(parts[1]);
  if (!Number.isInteger(prefix) || prefix < 22 || prefix > 30) return null;
  const octets = parts[0].split(".").map(Number);
  if (octets.length !== 4 || octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) return null;

  const ipVal = toUint(octets);
  const mask = (prefix === 0 ? 0 : (0xffffffff << (32 - prefix))) >>> 0;
  const network = (ipVal & mask) >>> 0;
  const totalAddresses = 2 ** (32 - prefix);
  const broadcast = (network + totalAddresses - 1) >>> 0;
  const usableCount = totalAddresses > 2 ? totalAddresses - 2 : 0;

  return {
    valid: true,
    normalized: `${fromUint(network)}/${prefix}`,
    network: fromUint(network),
    broadcast: fromUint(broadcast),
    netmask: fromUint(mask),
    firstUsable: usableCount > 0 ? fromUint((network + 1) >>> 0) : fromUint(network),
    lastUsable: usableCount > 0 ? fromUint((broadcast - 1) >>> 0) : fromUint(broadcast),
    totalAddresses,
    usableCount,
    prefix,
  };
}
