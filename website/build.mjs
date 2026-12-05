import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guides } from "./guides.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const output = path.resolve(process.argv[2] || path.join(root, "artifacts", "core-web"));
const version = (await readFile(path.join(root, "VERSION"), "utf8")).trim();
const landing = "https://kosmoscore.app";
const docs = "https://docs.kosmoscore.app";
const previews = {
  landing: "https://kosmoscore.jirat-dk.chatgpt.site",
  docs: "https://kosmoscore-docs.jirat-dk.chatgpt.site",
};
const release = "https://github.com/ibestdk/Kosmos/releases/tag/v" + version;
const sign = '<span class="orbit" aria-hidden="true"><i></i></span>';
const wordmark = sign + '<span class="wordmark">KOSMOS <span>core</span></span>';
const headings = ["Start here", "Configure", "Operate"];
const headingId = text => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");
const external = (site, route = "/") => (site === "docs" ? docs : landing) + route;
const siteLink = (site, route, label, cls = "") =>
  `<a class="${cls}" href="${external(site, route)}" data-preview="${previews[site] + route}">${label}</a>`;
const verify = name => path.join(output, name, "index.html");

function document({ title, description, canonical, body, className }) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="description" content="${description}">
<meta name="theme-color" content="#090909"><link rel="canonical" href="${canonical}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
<meta property="og:url" content="${canonical}"><meta property="og:type" content="website">
<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/site.css">
<script src="/site.js" defer></script></head><body class="${className}">
<a class="skip" href="#main">Skip to content</a>${body}</body></html>`;
}

function nav(onDocs) {
  return `<header class="top"><div class="top-inner">
    ${onDocs ? siteLink("landing", "/", wordmark, "brand") : `<a class="brand" href="/">${wordmark}</a>`}
    <nav aria-label="Main navigation">${onDocs
      ? siteLink("landing", "/", "Product") + '<a href="/install/" class="button small">Install</a>'
      : '<a href="#workflows">Workflows</a>' + siteLink("docs", "/", "Documentation", "button small")}
    </nav></div></header>`;
}

function footer(onDocs) {
  return `<footer class="site-footer"><div class="frame"><span>${wordmark}</span>
    <nav aria-label="Footer">${onDocs ? '<a href="/upgrades/">Upgrade guide</a>' : siteLink("docs", "/", "Documentation")}
    <a href="${release}">Release notes · v${version}</a></nav></div></footer>`;
}

function landingPage() {
  return document({
    title: "KOSMOS core — NOC and SOC operations",
    description: "A self-hosted workspace for network and security operations, from alert intake to incident response.",
    canonical: landing + "/",
    className: "product",
    body: `${nav(false)}<main id="main">
      <section class="hero">
        <div class="frame hero-inner"><div class="hero-copy">
          <span class="eyebrow">Self-hosted NOC &amp; SOC</span>
          <h1>One workspace for network and security operations.</h1>
          <p>Bring Zabbix and Wazuh alerts together, coordinate incident response, and see which services are affected.</p>
          <div class="hero-actions">${siteLink("docs", "/install/", "Get started", "button primary")}
            ${siteLink("docs", "/", "Read the docs", "button")}</div>
        </div><figure class="console-preview">
        <div class="preview-header"><i class="status-dot"></i><span>Operations view</span><small>Illustrative data</small></div>
        <div class="preview-body"><span class="preview-label">Suggested correlation</span>
          <strong>Core router</strong><small>Same registered asset · 12 minutes apart</small>
          <ul>
            <li><span><i class="bullet"></i> Zabbix</span><span>Packet loss</span></li>
            <li><span><i class="bullet security"></i> Wazuh</span><span>Authentication alert</span></li>
          </ul>
          <div class="preview-footer">Operator review required</div>
        </div></figure></div>
      </section>
      <section class="frame workflows" id="workflows">
        <div class="section-intro"><h2>From alert to resolution</h2><p>Follow evidence, ownership and service impact in the same console.</p></div>
        <div class="workflow-grid">
          <article><span>Triage</span><h3>Link related alerts</h3><p>Review suggested Zabbix and Wazuh correlations and confirm an incident with links to the source evidence.</p>${siteLink("docs", "/operations/", "Explore incident triage")}</article>
          <article><span>Response</span><h3>Reach the right team</h3><p>Route alerts to approved destinations, assign on-call coverage and escalate incidents that have yet to be acknowledged.</p>${siteLink("docs", "/notifications/", "See notification channels")}</article>
          <article><span>Recovery</span><h3>See service impact</h3><p>Track dependencies, availability, ingest health and restore evidence as you work toward recovery.</p>${siteLink("docs", "/operations/#monitor-services", "Review service health")}</article>
        </div>
      </section>
      <section class="frame capabilities" aria-label="Deployment and access">
        <article><h2>Deploy on your infrastructure</h2><p>Start with Docker Compose and versioned releases. The migration service prepares the database before the API starts.</p>${siteLink("docs", "/upgrades/", "Plan an upgrade")}</article>
        <article><h2>Keep control of access</h2><p>Use Authentik SSO, role-based permissions and audit exports. Configure OpenRouter triage and its spending policy when you need it.</p>${siteLink("docs", "/security/", "Read the access guide")}</article>
      </section>
    </main>${footer(false)}`,
  });
}

function sidebar(active) {
  return `<aside class="docs-nav"><button id="docs-menu" class="button small" type="button" aria-controls="guide-nav" aria-expanded="false">Browse guides</button>
    <nav id="guide-nav" aria-label="Documentation">
    <a href="/" ${active === "" ? 'aria-current="page"' : ""}>Documentation home</a>
    ${headings.map(group => `<section><h2>${group}</h2>${guides.filter(guide => guide.group === group)
      .map(guide => `<a href="/${guide.slug}/" ${active === guide.slug ? 'aria-current="page"' : ""}>${guide.title}</a>`).join("")}</section>`).join("")}
    </nav></aside>`;
}

const search = `<div class="docs-search"><label for="search-guides">Search guides</label>
  <input id="search-guides" type="search" autocomplete="off" placeholder="Search setup, notifications, audit…" aria-controls="search-results">
  <div id="search-results" aria-live="polite" hidden></div></div>`;

function docsPage(guide) {
  const isHome = !guide;
  const title = guide?.title || "Documentation";
  return document({
    title: `${title} — KOSMOS core`, description: guide?.summary || "Install, configure and operate the KOSMOS core workspace.",
    canonical: `${docs}/${guide ? guide.slug + "/" : ""}`, className: "docs",
    body: `${nav(true)}<div class="frame docs-grid">${sidebar(guide?.slug || "")}
      <main id="main" class="docs-content">${search}
      <div class="docs-intro"><div class="eyebrow">${guide?.group || "KOSMOS core"}</div>
      <h1>${title}</h1><p>${guide?.summary || "Install KOSMOS core, connect your alert sources, and keep your operations workspace running."}</p></div>
      ${isHome ? `<div class="guide-grid">${guides.map(item => `<a class="guide-card" href="/${item.slug}/"><small>${item.group}</small>
        <strong>${item.title}</strong><span>${item.summary}</span></a>`).join("")}</div>`
      : `<article>${guide.sections.map(([title, html]) => `<section id="${headingId(title)}"><h2>${title}</h2>${html}</section>`).join("")}</article>`}
      </main>
      ${isHome ? "" : `<aside class="docs-toc"><nav aria-label="On this page"><h2>On this page</h2>${guide.sections
        .map(([title]) => `<a href="#${headingId(title)}">${title}</a>`).join("")}</nav></aside>`}
      </div>${footer(true)}`,
  });
}

const favicon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#17151b"/><g fill="none" stroke-width="2.5"><ellipse cx="32" cy="32" rx="22" ry="9" stroke="#b5a5ff" transform="rotate(-41 32 32)"/><ellipse cx="32" cy="32" rx="11" ry="16" stroke="#85dfe1" transform="rotate(-41 32 32)"/></g><circle cx="32" cy="32" r="4" fill="#e8f8fa"/><circle cx="46" cy="12" r="2" fill="#85dfe1"/></svg>';

for (const site of ["landing", "docs"]) {
  const destination = path.join(output, site);
  await mkdir(destination, { recursive: true });
  await Promise.all([
    copyFile(path.join(here, "site.css"), path.join(destination, "site.css")),
    copyFile(path.join(here, "site.js"), path.join(destination, "site.js")),
    writeFile(path.join(destination, "favicon.svg"), favicon),
  ]);
}

await Promise.all([
  writeFile(verify("landing"), landingPage()),
  copyFile(path.join(root, "web", "app", "galaxy.webp"), path.join(output, "landing", "galaxy.webp")),
  writeFile(verify("docs"), docsPage()),
  writeFile(path.join(output, "docs", "search.json"), JSON.stringify(guides.map(({ slug, title, summary, group, sections }) => ({
    slug, title, summary, search: [group, ...sections.flat()].join(" ").replace(/<[^>]+>/g, " "),
  })))),
  ...guides.map(async guide => {
    const destination = path.join(output, "docs", guide.slug);
    await mkdir(destination, { recursive: true });
    await writeFile(path.join(destination, "index.html"), docsPage(guide));
  }),
]);

console.log("Built KOSMOS core landing and documentation in " + output);
