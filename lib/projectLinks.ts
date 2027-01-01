/**
 * A project's own address: /projects/<id>, lower case (/projects/crews for
 * CrewS). The static export writes a page for each (app/projects/[id]), and
 * the gallery puts the same address up as a project's dialog opens.
 */
export const projectSlug = (project: { id: string }) => project.id.toLowerCase();
export const projectPath = (project: { id: string }) => `/projects/${projectSlug(project)}`;

/** The project's notes, as its dialog lists them. */
export const projectNotes = (project: { details: string }) => project.details.split("|").map((detail) => detail.trim());
