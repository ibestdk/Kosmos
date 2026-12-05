"use client";

import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { request, useRead, type Navigate } from "./api";
import { ActionForm, Field, Panel, State, field } from "./shared";

type Wizard = { completed: boolean; needsSetup: boolean; site: boolean; integrations: boolean; notifications: boolean };

export function BootstrapForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const token = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  return <>
    <h1>Set up KOSMOS core</h1>
    <p>Create the first administrator using the one-time setup token from your installation.</p>
    <ActionForm submit="Create administrator" onSaved={onDone} onSubmit={f => {
      const setupToken = field(f, "token");
      const passphrase = String(f.get("password") || "");
      if (token.current) token.current.value = "";
      if (password.current) password.current.value = "";
      return request("/setup/administrator", "POST", { token: setupToken, username: field(f, "username"), password: passphrase });
    }}>
      <label className="field"><span>Setup token</span><input className="setting-input" ref={token} type="password" name="token"
        maxLength={200} autoComplete="off" required /></label>
      <Field label="Administrator username" name="username" required />
      <label className="field"><span>Administrator password</span><input className="setting-input" ref={password} type="password"
        name="password" minLength={14} maxLength={256} autoComplete="new-password" required /></label>
    </ActionForm>
    <Button type="button" variant="outline" onClick={onCancel}>Back to sign in</Button>
  </>;
}

export function InstallationWizard({ navigate }: { navigate: Navigate }) {
  const wizard = useRead<Wizard>("/setup/wizard");
  const current = wizard.value;
  if (!current) return <State error={wizard.error} retry={wizard.refresh} />;
  return <div className="stack">
    <Panel title="Site and environment">
      {current.site ? <p>Site configured</p> : <ActionForm submit="Create site" onSaved={wizard.refresh}
        onSubmit={f => request("/sites", "POST", { name: field(f, "name"), environment: field(f, "environment") })}>
        <Field label="Site name" name="name" required /><Field label="Environment" name="environment" placeholder="Production" required />
      </ActionForm>}
    </Panel>
    <Panel title="Connect alert sources">
      <p className="description">{current.integrations ? "An ingestion integration is configured." : "Connect a Zabbix or Wazuh integration when the source is ready."}</p>
      <Button type="button" variant="outline" onClick={() => navigate("integrations")}>Open integrations</Button>
    </Panel>
    <Panel title="Notifications">
      <p className="description">{current.notifications ? "An alert destination is enabled." : "Add an alert destination, send a test, then enable delivery."}</p>
      <Button type="button" variant="outline" onClick={() => navigate("settings", { tab: "notifications" })}>Configure notifications</Button>
    </Panel>
    {current.site && !current.completed && <ActionForm submit="Finish setup" onSaved={() => navigate("overview")}
      onSubmit={() => request("/setup/complete", "POST")} />}
    {current.completed && <p>Installation setup complete.</p>}
  </div>;
}
