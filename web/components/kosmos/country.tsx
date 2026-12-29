const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

export function countryName(code?: string | null, unknown = "Unknown"): string {
  const iso = code?.toUpperCase();
  const name = iso && /^[A-Z]{2}$/.test(iso) ? names.of(iso) : undefined;
  return name || unknown;
}

export function Country({ code, unknown = "Unknown", flagOnly = false }: { code?: string | null; unknown?: string; flagOnly?: boolean }) {
  const iso = code?.toUpperCase();
  const name = iso && /^[A-Z]{2}$/.test(iso) ? names.of(iso) : undefined;
  if (!iso || !name) return <>{unknown}</>;
  if (flagOnly) return <span className={"fi fi-" + iso.toLowerCase()} role="img" aria-label={name} title={name} />;
  return <><span className={"fi fi-" + iso.toLowerCase()} aria-hidden="true" /> {name}</>;
}
