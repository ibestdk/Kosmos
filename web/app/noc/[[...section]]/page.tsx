import { Console } from "@/components/kosmos/console";
import { nocPages } from "@/components/kosmos/noc-routes";

export const dynamicParams = false;

export function generateStaticParams() {
  return nocPages.map(page => ({ section: page.path.split("/").slice(2) }));
}

export default function Page() {
  return <Console />;
}
