const previewHost = location.hostname.endsWith(".chatgpt.site");
if (previewHost) {
  for (const link of document.querySelectorAll("a[data-preview]")) link.href = link.dataset.preview;
}

const menu = document.getElementById("docs-menu");
if (menu) {
  menu.addEventListener("click", () => {
    const next = menu.getAttribute("aria-expanded") !== "true";
    menu.setAttribute("aria-expanded", String(next));
  });
}

const input = document.getElementById("search-guides");
const results = document.getElementById("search-results");
let catalog;

if (input && results) {
  input.addEventListener("input", async () => {
    const query = input.value.trim().toLowerCase();
    results.replaceChildren();
    results.hidden = !query;
    if (!query) return;
    try {
      catalog ??= fetch("/search.json").then(response => {
        if (!response.ok) throw new Error("Search unavailable");
        return response.json();
      });
      const guides = await catalog;
      if (input.value.trim().toLowerCase() !== query) return;
      const matches = guides.filter(guide => {
        const text = [guide.title, guide.summary, guide.search].join(" ").toLowerCase();
        return query.split(/\s+/).every(word => text.includes(word));
      });
      const list = document.createElement("ul");
      for (const guide of matches) {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = "/" + guide.slug + "/";
        link.textContent = guide.title;
        const summary = document.createElement("p");
        summary.textContent = guide.summary;
        item.append(link, summary);
        list.append(item);
      }
      if (matches.length) results.replaceChildren(list);
      else results.textContent = "No guides match that search.";
    } catch {
      catalog = undefined;
      if (input.value.trim().toLowerCase() === query) results.textContent = "Search is unavailable. Browse the guides.";
    }
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    input.value = "";
    results.replaceChildren();
    results.hidden = true;
  });
}
