import { notFound } from "next/navigation";
import projectsData from "@data/projectsDat";
import { projectPath, projectSlug } from "@lib/projectLinks";
import { projectDescription, projectStructuredData } from "@lib/projectSchema";
import { createPageMetadata } from "@lib/seo";
import ProjectsPage from "../ProjectsPage";

type Params = { params: Promise<{ id: string }> };

const projectOf = (slug: string) => projectsData.find((project) => projectSlug(project) === slug);

// Each project's own page, written by the static export (GitHub Pages has no
// server to answer any other): the gallery with that project's dialog open,
// its brief in the HTML, its own title, description, canonical URL and
// structured data. The gallery puts the same address up as a dialog opens.
export const dynamicParams = false;

export function generateStaticParams() {
  return projectsData.map((project) => ({ id: projectSlug(project) }));
}

export async function generateMetadata({ params }: Params) {
  const project = projectOf((await params).id);
  if (!project) return {};
  return createPageMetadata({
    // The same title the gallery gives the tab while the project is open.
    title: `${project.name} | Projects`,
    description: projectDescription(project),
    path: projectPath(project),
  });
}

export default async function Page({ params }: Params) {
  const project = projectOf((await params).id);
  if (!project) notFound();
  return (
    <>
      {/* "<" escaped, as Next's JSON-LD guide advises. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(projectStructuredData(project)).replace(/</g, "\\u003c") }}
      />
      <ProjectsPage linkedId={project.id} />
    </>
  );
}
