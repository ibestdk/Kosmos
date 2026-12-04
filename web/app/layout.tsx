import type { Metadata } from "next";
import "./globals.css";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "./kosmos.css";
import "./dashboard.css";

export const metadata: Metadata = {
  title: "Kosmos — Security and Network Operations",
  applicationName: "Kosmos",
  description: "Security and infrastructure operations workspace",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="en" className="dark"><body>{children}</body></html>;
}
