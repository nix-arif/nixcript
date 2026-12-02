import { RedirectNotFound } from "@/components/redirect-not-found";

// Every 404 (an address that matches nothing, or a record that is gone: notFound()) lands here.
export default function NotFound() {
  return <RedirectNotFound />;
}
