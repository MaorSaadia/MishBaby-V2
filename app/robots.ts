import type { MetadataRoute } from "next";
import { siteConfig } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/newsletter/", "/api/newsletter/", "/studio/", "/api/studio/", "/api/analytics/", "/api/amazon/", "/api/aliexpress/", "/account/", "/auth/", "/sign-in", "/sign-up", "/forgot-password", "/update-password"],
    },
    sitemap: `${siteConfig.url}/sitemap.xml`,
    host: siteConfig.url,
  };
}
