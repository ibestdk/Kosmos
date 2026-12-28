import { CommandCenterApp } from "@/components/command-center-app";
import { getCommandCenterStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const store = getCommandCenterStore();
  store.start();
  const initialSnapshot = store.getSnapshot();
  const webhookEnabled = Boolean(process.env.KOSMOS_WEBHOOK_SECRET?.trim());

  return (
    <CommandCenterApp
      initialSnapshot={initialSnapshot}
      webhookEnabled={webhookEnabled}
    />
  );
}
