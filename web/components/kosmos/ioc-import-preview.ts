function canonicalAddress(value: string) {
  if (!value.includes(":")) {
    const octets = value.split(".");
    return octets.length === 4 && octets.every(part => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255) ? value : "";
  }
  if (value.length > 45 || !/^[a-f\d:.]+$/i.test(value)) return "";
  try {
    // URL's IPv6 parser canonicalizes address literals without making a request.
    return new URL(`http://[${value}]/`).hostname;
  } catch {
    return "";
  }
}

export function previewIndicatorImport(addresses: string, watchlist: string[]) {
  const entries = addresses.split(/[,\r\n \t]+/).filter(Boolean);
  const existing = new Set(watchlist.map(canonicalAddress));
  const seen = new Set<string>();
  const invalid: string[] = [];
  let duplicates = 0;
  for (const entry of entries.slice(0, 100)) {
    const canonical = canonicalAddress(entry);
    if (!canonical) invalid.push(entry);
    else if (existing.has(canonical) || seen.has(canonical)) duplicates++;
    else seen.add(canonical);
  }
  return { count: entries.length, invalid, duplicates, newCount: seen.size };
}
