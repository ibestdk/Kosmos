import type { NextRequest } from "next/server";
import { getCommandCenterStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  const store = getCommandCenterStore();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const unsubscribe = store.subscribe(snapshot => {
        send(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
      });

      const keepalive = setInterval(() => {
        send(`: keepalive ${Date.now()}\n\n`);
      }, 15_000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepalive);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      request.signal.addEventListener("abort", cleanup, { once: true });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
