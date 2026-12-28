import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "KOSMOS Engineering Command Center",
  description: "Standalone real-time engineering mission control for Project Kosmos issues, PRs, CI pipelines, and agent heartbeats.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased selection:bg-sky-500/30">{children}</body>
    </html>
  );
}
