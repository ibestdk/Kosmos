import { Globe } from "lucide-react";

const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

export function isPrivateOrLocalIp(ip?: string | null): boolean {
  if (!ip) return false;
  const s = ip.trim().toLowerCase();
  if (!s) return false;
  if (s === "::1" || s.startsWith("fe80:") || s.startsWith("fc") || s.startsWith("fd")) return true;
  if (s.startsWith("10.") || s.startsWith("127.") || s.startsWith("192.168.") || s.startsWith("169.254.")) return true;
  const m172 = /^172\.(\d+)\./.exec(s);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  const m100 = /^100\.(\d+)\./.exec(s);
  if (m100 && Number(m100[1]) >= 64 && Number(m100[1]) <= 127) return true;
  return false;
}

export function countryName(code?: string | null, unknown = "Unknown"): string {
  const iso = code?.toUpperCase();
  const name = iso && /^[A-Z]{2}$/.test(iso) ? names.of(iso) : undefined;
  return name || unknown;
}

export function Country({
  code,
  unknown = "Unknown",
  flagOnly = false,
  globeOnUnknown = true,
}: {
  code?: string | null;
  unknown?: string;
  flagOnly?: boolean;
  globeOnUnknown?: boolean;
}) {
  const iso = code?.toUpperCase();
  const name = iso && /^[A-Z]{2}$/.test(iso) ? names.of(iso) : undefined;
  if (!iso || !name) {
    if (flagOnly) {
      return globeOnUnknown ? (
        <span className="ip-globe-wrap" role="img" aria-label={unknown || "Unknown location"} title={unknown || "Unknown / Private IP"}>
          <Globe size={13} className="ip-globe-icon" aria-hidden="true" />
        </span>
      ) : null;
    }
    return (
      <span className="country-with-globe">
        {globeOnUnknown && <Globe size={13} className="ip-globe-icon" aria-hidden="true" />}
        <span>{unknown}</span>
      </span>
    );
  }
  if (flagOnly) return <span className={"fi fi-" + iso.toLowerCase()} role="img" aria-label={name} title={name} />;
  return <><span className={"fi fi-" + iso.toLowerCase()} aria-hidden="true" /> {name}</>;
}

export function IpWithFlag({
  ip,
  country,
  port,
  mono = true,
}: {
  ip?: string | null;
  country?: string | null;
  port?: number | null;
  mono?: boolean;
}) {
  if (!ip) return <>—</>;
  const iso = country?.toUpperCase();
  const name = iso && /^[A-Z]{2}$/.test(iso) ? names.of(iso) : undefined;
  const fallbackTitle = isPrivateOrLocalIp(ip) ? "Private / Internal IP" : "Unknown country";
  const text = port != null ? `${ip}:${port}` : ip;

  return (
    <span className="ip-with-flag" title={name ? `${name} · ${text}` : `${fallbackTitle} · ${text}`}>
      {iso && name ? (
        <span className={"fi fi-" + iso.toLowerCase()} role="img" aria-label={name} />
      ) : (
        <Globe size={13} className="ip-globe-icon" aria-hidden="true" />
      )}
      {mono ? <code className="cell-mono">{text}</code> : <span>{text}</span>}
    </span>
  );
}
