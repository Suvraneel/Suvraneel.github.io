import projectsData from "@data/projectsDat";
import { projectNotes, projectPath } from "@lib/projectLinks";
import { siteName, siteUrl } from "@lib/seo";

type Project = (typeof projectsData)[number];

const absolute = (path: string) => new URL(path, siteUrl).toString();

/** The Person node's id in the layout's structured data. */
const personId = absolute("/#person");

/**
 * A project's one-line description, for its page's meta description and
 * structured data: the first of its notes, as the dialog opens with it.
 */
export const projectDescription = (project: Project) => projectNotes(project)[0] ?? project.name;

/**
 * Structured data for a project's own page: the project itself (a
 * SoftwareApplication for the flagship products, which carry `app`; the rest
 * as creative work), by the layout's Person, and where the page sits in the
 * site. Only what the project's data says: no ratings, prices or dates it
 * doesn't give.
 */
export function projectStructuredData(project: Project) {
  const page = absolute(projectPath(project));
  const links = [project.url, project.github].filter((link) => link !== "#");
  const description = projectDescription(project);
  const app = "app" in project ? project.app : undefined;
  const work = {
    "@id": `${page}#project`,
    name: project.name,
    description,
    image: absolute(project.thumbnail),
    author: { "@id": personId },
    creator: { "@id": personId },
    mainEntityOfPage: page,
    keywords: project.tech_stk.join(", "),
    ...(links.length > 0 && { sameAs: links }),
  };
  return {
    "@context": "https://schema.org",
    "@graph": [
      app
        ? {
            "@type": "SoftwareApplication",
            ...work,
            url: project.url !== "#" ? project.url : page,
            applicationCategory: app.category,
            operatingSystem: app.os,
            ...("free" in app && app.free && { isAccessibleForFree: true, offers: { "@type": "Offer", price: "0", priceCurrency: "USD" } }),
          }
        : { "@type": "CreativeWork", ...work, url: page },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: siteName, item: absolute("/") },
          { "@type": "ListItem", position: 2, name: "Projects", item: absolute("/projects") },
          { "@type": "ListItem", position: 3, name: project.name, item: page },
        ],
      },
    ],
  };
}
