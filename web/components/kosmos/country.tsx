const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

export function Country({ code, unknown = "Unknown" }: { code?: string | null; unknown?: string }) {
  const iso = code?.toUpperCase();
  const name = iso && /^[A-Z]{2}$/.test(iso) ? names.of(iso) : undefined;
  if (!iso || !name) return <>{unknown}</>;
  return <><span className={"fi fi-" + iso.toLowerCase()} aria-hidden="true" /> {name}</>;
}
