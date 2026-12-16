import type { Metadata } from "next";
import "./globals.css";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "flag-icons/css/flag-icons.min.css";
import "./kosmos.css";
import "./dashboard.css";
import "./console-refresh.css";

export const metadata: Metadata = {
  title: "KOSMOS core — Security and Network Operations",
  applicationName: "KOSMOS core",
  description: "Security and infrastructure operations workspace",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="en" className="dark"><body>{children}</body></html>;
}
