"use client";
import Script from "next/script";
import { usePathname } from "next/navigation";

export function UmamiScript({ websiteId }: { websiteId: string }) {
  const pathname = usePathname();
  // Do not even load a third-party tracker on a confirmation landing page.
  if (pathname === "/newsletter" || pathname.startsWith("/newsletter/")) return null;
  return <Script id="mishbaby-umami-analytics" src="https://cloud.umami.is/script.js" strategy="afterInteractive"
    data-website-id={websiteId} data-domains="mishbaby.com,www.mishbaby.com"
    data-exclude-search="true" data-exclude-hash="true" data-do-not-track="true"
    data-performance="true" data-before-send="mishbabyUmamiBeforeSend" />;
}
