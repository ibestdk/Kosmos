import type { Metadata } from "next";
import "./globals.css";
import "./kosmos.css";

export const metadata: Metadata = {
  title: "Kosmos — Operations",
  description: "Security and infrastructure operations workspace",

};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="en" className="dark"><body>{children}</body></html>;
}
