"use client";

import { useRef, useState } from "react";
import { request, useRead } from "./api";
import { ActionForm, Fields, Panel, State, field } from "./shared";

type Model = {
  id: string; name: string; free: boolean; promptPerMillion: number; completionPerMillion: number; perRequest: number;
};

type Policy = {
  state: "Configured" | "Disabled"; managed: boolean; enabled: boolean; primary?: string; fallback?: string;
  allowPaid: boolean; requireZdr: boolean; autoTriage: boolean; maxPerRequest: number; dailyBudget: number;
  monthlyBudget: number; keySource: "Stored" | "Environment" | "None" | "Unavailable";
};

const credentialLabel = {
  Stored: "Encrypted API key stored",
  Environment: "Using deployment API key",
  None: "No API key configured",
  Unavailable: "Stored key unavailable. Recover the server key ring or replace the OpenRouter key.",
};

const money = (value: number) => "$" + new Intl.NumberFormat("en", { maximumFractionDigits: 12 }).format(value);

export function OpenRouterSettings() {
  const policy = useRead<Policy>("/openrouter");
  const models = useRead<Model[]>("/openrouter/models");
  if (!policy.value) return <State error={policy.error} retry={policy.refresh} />;
  const saved = policy.value;
  return <div className="stack">
    <Credential policy={saved} onSaved={policy.refresh} />
    <Routing key={JSON.stringify(saved)} policy={saved} models={models.value || []} catalogError={models.error}
      refreshCatalog={models.refresh} onSaved={policy.refresh} />
  </div>;
}

function Credential({ policy, onSaved }: { policy: Policy; onSaved: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const route = "/openrouter/credential";
  const https = typeof window !== "undefined" && window.location.protocol === "https:";
  return <Panel title="OpenRouter API key">
    <p className="description">{credentialLabel[policy.keySource]}</p>
    {https && <ActionForm submit={policy.keySource === "Stored" ? "Replace API key" : "Save API key"} onSaved={onSaved}
      onSubmit={f => {
        const apiKey = field(f, "apiKey");
        if (input.current) input.current.value = "";
        return request(route, "PUT", { mode: "Store", apiKey });
      }}>
      <label className="field"><span>Inference API key</span><input ref={input} className="setting-input" type="password"
        name="apiKey" required minLength={25} maxLength={210} autoComplete="new-password" spellCheck={false} /></label>
    </ActionForm>}
    <p className="description"><small>{https ? "Kosmos tests the key without sending incident data." : "Open Kosmos over HTTPS to enter an API key."}</small></p>
    {policy.keySource !== "Environment" && <ActionForm submit="Use deployment API key" onSaved={onSaved}
      onSubmit={() => request(route, "PUT", { mode: "Environment" })} />}
    {policy.keySource !== "None" && <ActionForm submit="Clear current API key source" onSaved={onSaved}
      onSubmit={() => request(route, "PUT", { mode: "Clear" })} />}
  </Panel>;
}

function Routing({ policy, models, catalogError, refreshCatalog, onSaved }: {
  policy: Policy; models: Model[]; catalogError?: string; refreshCatalog: () => void; onSaved: () => void;
}) {
  const [primary, setPrimary] = useState(policy.primary ?? "");
  const [fallback, setFallback] = useState(policy.fallback ?? "");
  const [allowPaid, setAllowPaid] = useState(policy.managed && policy.allowPaid);
  const [tier, setTier] = useState("All");
  const [filter, setFilter] = useState("");
  const search = filter.trim().toLowerCase();
  const filtered = models.filter(model => (allowPaid || model.free) &&
    (tier === "All" || model.free === (tier === "Free")) && (model.name + " " + model.id).toLowerCase().includes(search));
  const availableModels = (selection: string) => filtered.some(x => x.id === selection) ? filtered :
    [...models.filter(x => x.id === selection), ...filtered];
  const verifiedPrimary = models.find(x => x.id === primary);
  const verifiedFallback = models.find(x => x.id === fallback);

  function modelOptions(selection: string, empty: string) {
    const options = availableModels(selection);
    return <>
      <option value="">{empty}</option>
      {selection && !options.some(x => x.id === selection) && <option value={selection}>{selection} · Unverified</option>}
      {options.map(model =>
        <option key={model.id} value={model.id} disabled={!allowPaid && !model.free}>{model.free ? "Free" : "Paid"} · {model.name} ({model.id})</option>)}
    </>;
  }

  return <Panel title="OpenRouter model routing">
    <p className="description">{policy.managed ? "Managed in Kosmos" : "Using settings from the deployment"} · {policy.state}</p>
    {catalogError && <State error={catalogError} retry={refreshCatalog} />}
    {!catalogError && models.length === 0 && <State>Loading the OpenRouter model catalog…</State>}
    <ActionForm submit="Save AI settings" onSaved={onSaved} onSubmit={f => request("/openrouter", "PUT", {
      enabled: f.has("enabled"), primary: primary || null, fallback: fallback || null, allowPaid,
      requireZdr: f.has("zdr"), autoTriage: f.has("auto"), maxPerRequest: allowPaid ? Number(field(f, "max")) : 0,
      dailyBudget: Number(field(f, "daily")), monthlyBudget: Number(field(f, "monthly")),
    })}>
      <fieldset className="ops-fieldset wide">
        <legend>Model selection</legend>
        <div className="ops-choices">
          <label><input type="checkbox" name="enabled" defaultChecked={policy.managed ? policy.enabled : policy.state === "Configured"} /> Enable OpenRouter</label>
          <label><input type="checkbox" checked={allowPaid} onChange={e => {
            setAllowPaid(e.target.checked);
            if (e.target.checked) return;
            if (verifiedPrimary && !verifiedPrimary.free) setPrimary("");
            if (verifiedFallback && !verifiedFallback.free) setFallback("");
            setTier("All");
          }} /> Allow paid requests</label>
        </div>
        <label className="field"><span>Search models</span><input className="setting-input" type="search" value={filter}
          onChange={e => setFilter(e.target.value)} /></label>
        <label className="field"><span>Pricing filter</span><select value={tier} onChange={e => setTier(e.target.value)}>
          <option>All</option><option>Free</option>{allowPaid && <option>Paid</option>}
        </select></label>
        <label className="field"><span>Primary model</span><select value={primary} onChange={e => {
          setPrimary(e.target.value);
          if (e.target.value === fallback) setFallback("");
        }}>{modelOptions(primary, "Choose a model")}</select></label>
        <ModelPrice model={verifiedPrimary} />
        <label className="field"><span>Fallback model</span><select value={fallback} onChange={e => setFallback(e.target.value)}>
          {modelOptions(fallback, "None")}</select></label>
        <ModelPrice model={verifiedFallback} />
      </fieldset>
      <fieldset className="ops-fieldset wide">
        <legend>Budgets (USD)</legend>
        <div className="ops-choices">
          {allowPaid && <Budget label="Reserve per paid attempt" name="max" value={policy.maxPerRequest} maximum={1000} />}
          <Budget label="Daily AI budget" name="daily" value={policy.dailyBudget} maximum={100000} />
          <Budget label="Monthly AI budget" name="monthly" value={policy.monthlyBudget} maximum={100000} />
        </div>
        <small>Limits apply to Kosmos. OpenRouter can enforce a separate spending limit on the key.</small>
      </fieldset>
      <fieldset className="ops-fieldset wide">
        <legend>Privacy and triage</legend>
        <div className="ops-choices">
          <label><input type="checkbox" name="zdr" defaultChecked={policy.managed ? policy.requireZdr : true} /> Require Zero Data Retention endpoints</label>
          <label><input type="checkbox" name="auto" defaultChecked={policy.autoTriage} /> Automatically analyze high-priority incidents</label>
        </div>
        <small>Kosmos sends bounded incident evidence and requests provider data collection be denied.</small>
      </fieldset>
    </ActionForm>
  </Panel>;
}

function Budget({ label, name, value, maximum }: { label: string; name: string; value: number; maximum: number }) {
  return <label className="field"><span>{label}</span><input className="setting-input" type="number" name={name} min={0}
    max={maximum} step="any" defaultValue={value} required /></label>;
}

function ModelPrice({ model }: { model?: Model }) {
  if (!model) return null;
  if (model.free) return <small>Catalog price: free</small>;
  return <Fields entries={[["Input per million tokens", money(model.promptPerMillion)], ["Output per million tokens", money(model.completionPerMillion)],
    ["Per request", money(model.perRequest)]]} />;
}
