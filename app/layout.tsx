import type { Metadata } from "next";
import Script from "next/script";
import "../styles/globals.css";
import AppShell from "@components/AppShell";
import { spaceBoards, tasaOrbiter } from "@font";
import { GA_TRACKING_ID, gtagInit } from "@lib/gtag";
import { homeTitle, profileUrls, shareImage, siteDescription, siteName, siteUrl, twitterHandle } from "@lib/seo";

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: {
    default: homeTitle,
    template: "%s | Suvraneel Bhuin",
  },
  description: siteDescription,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    locale: "en_IN",
    siteName,
    title: homeTitle,
    description: siteDescription,
    url: "/",
    images: [shareImage],
  },
  twitter: {
    card: "summary_large_image",
    site: twitterHandle,
    creator: twitterHandle,
    title: homeTitle,
    description: siteDescription,
    images: [shareImage],
  },
  robots: { index: true, follow: true },
  icons: { icon: "/favicon.ico" },
  verification: {
    google: "J9uDTeg3iujyef0pzqJ7s7xDlmizshJEn0767--L3nA",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Person",
        "@id": `${siteUrl}#person`,
        name: siteName,
        url: siteUrl.toString(),
        // The portrait on Home, so the profiles' photos can be matched to this one.
        image: new URL("/images/Suvraneel_DP-1200.webp", siteUrl).toString(),
        jobTitle: "Advanced Application Engineering Senior Analyst",
        worksFor: { "@type": "Organization", name: "Accenture" },
        email: "mailto:bsuvraneel@gmail.com",
        sameAs: profileUrls,
      },
      {
        "@type": "WebSite",
        "@id": `${siteUrl}#website`,
        name: `${siteName} Portfolio`,
        url: siteUrl.toString(),
        description: siteDescription,
        publisher: { "@id": `${siteUrl}#person` },
      },
    ],
  };

  return (
    // The fonts' CSS variables (--font-TASAOrb, --font-spaceBoards), for CSS that
    // can't take next/font's generated class names (the rail labels).
    <html lang="en" className={`${tasaOrbiter.variable} ${spaceBoards.variable}`} suppressHydrationWarning>
      <head>
        {/* Before first paint: marks that JavaScript runs, so motion that starts hidden
            (the Contact signature) can hold from the first frame instead of flashing
            its finished state until hydration. No JS, no class: it stays shown. */}
        <script dangerouslySetInnerHTML={{ __html: `document.documentElement.classList.add("js")` }} />
        {/* Without JavaScript the Home preloader's cover would never lift: never show it. */}
        <noscript>
          <style>{`.preloader{display:none}.project-brief{position:static;width:auto;height:auto;margin:2.5rem 0 0;overflow:visible;clip-path:none;white-space:normal;max-width:48rem;line-height:1.6;color:rgb(255 255 255/0.75)}.project-brief h2{font-size:1.5rem;color:#fff}.project-brief ul{margin:1rem 0;padding-left:1.25rem;list-style:disc}.project-brief a{text-decoration:underline}`}</style>
        </noscript>
        {/* Who the site is by (Person, with its profiles as sameAs) and the site itself,
            on every page. "<" escaped, as Next's JSON-LD guide advises, so no string
            in it can ever close the script. */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }}
        />
      </head>
      <body>
        {GA_TRACKING_ID && (
          <>
            <script dangerouslySetInnerHTML={{ __html: gtagInit(GA_TRACKING_ID) }} />
            {/* gtag.js (~175 KB) loads once the page is idle, off the critical path;
                the queue above holds the first page view until it arrives. */}
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${GA_TRACKING_ID}`}
              strategy="lazyOnload"
            />
          </>
        )}
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
