"use client";

import { useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

export type ToastTone = "error" | "warning" | "success" | "info";

export type ToastItem = {
  id: number;
  tone: ToastTone;
  title?: string;
  message: string;
  durationMs: number;
};

type Listener = (item: ToastItem) => void;

let nextToastId = 1;
const listeners = new Set<Listener>();

export function notify(input: { message: string; title?: string; tone?: ToastTone; durationMs?: number }) {
  const tone = input.tone ?? "info";
  const item: ToastItem = {
    id: nextToastId++,
    tone,
    title: input.title,
    message: input.message,
    durationMs: input.durationMs ?? (tone === "error" || tone === "warning" ? 6500 : 3800),
  };
  listeners.forEach(fn => fn(item));
}

export function notifyError(message: string, title = "Action failed") {
  notify({ tone: "error", title, message });
}

export function notifyWarning(message: string, title = "Notice") {
  notify({ tone: "warning", title, message });
}

export function notifySuccess(message: string, title?: string) {
  notify({ tone: "success", title, message });
}

export function notifyInfo(message: string, title?: string) {
  notify({ tone: "info", title, message });
}

export function ToastViewport() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [pausedId, setPausedId] = useState<number | null>(null);

  useEffect(() => {
    const onToast: Listener = item => {
      setItems(prev => {
        // Deduplicate identical consecutive message currently visible
        if (prev.some(p => p.message === item.message && p.tone === item.tone)) return prev;
        return [...prev.slice(-4), item];
      });
    };
    listeners.add(onToast);
    return () => {
      listeners.delete(onToast);
    };
  }, []);

  useEffect(() => {
    if (items.length === 0) return;
    const timers = items
      .filter(i => i.id !== pausedId)
      .map(i =>
        window.setTimeout(() => {
          setItems(prev => prev.filter(x => x.id !== i.id));
        }, i.durationMs),
      );
    return () => timers.forEach(t => window.clearTimeout(t));
  }, [items, pausedId]);

  if (items.length === 0) return null;

  return (
    <div className="toast-viewport" aria-label="Notifications">
      {items.map(item => {
        const Icon = item.tone === "error"
          ? AlertCircle
          : item.tone === "warning"
            ? AlertTriangle
            : item.tone === "success"
              ? CheckCircle2
              : Info;
        return (
          <div
            key={item.id}
            className="toast-card"
            data-tone={item.tone}
            role={item.tone === "error" || item.tone === "warning" ? "alert" : "status"}
            aria-live={item.tone === "error" ? "assertive" : "polite"}
            onMouseEnter={() => setPausedId(item.id)}
            onMouseLeave={() => setPausedId(cur => (cur === item.id ? null : cur))}
          >
            <span className="toast-icon" aria-hidden="true"><Icon size={16} /></span>
            <div className="toast-body">
              {item.title && <strong className="toast-title">{item.title}</strong>}
              <p className="toast-message">{item.message}</p>
            </div>
            <button
              type="button"
              className="toast-close"
              aria-label="Dismiss notification"
              onClick={() => setItems(prev => prev.filter(x => x.id !== item.id))}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
