"use client";

import {
  AnimatePresence,
  motion,
  useIsPresent,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import LiftHeading from "@components/LiftHeading";
import type { ProjectModalHandle } from "@components/ProjectModal";
import {
  dimmedBy,
  isOnScreen,
  THUMBNAIL_BACKDROP_CLASS,
  THUMBNAIL_EDGE_STYLE,
  THUMBNAIL_MOUNT_CLASS,
  THUMBNAIL_VEIL_CLASS,
  type ModalSource,
} from "@components/projectTile";
import { ArrowRightIcon } from "@components/animate-ui/icons/arrow-right";
import { layerPathOf, layoutTop, whenPlaced, whenSettled } from "@components/transition/arrival";
import { getTransition, isInFlight } from "@components/transition/transitionStore";
import projectsData, { type ThumbLoop } from "@data/projectsDat";
import ProjectHero, { type HeroBrand } from "./ProjectHero";
import { useLoopPlayback } from "./useLoopPlayback";
import { spaceBoards, tasaOrbiter } from "@font";
import { useLiftEntrance } from "@hooks/useLiftEntrance";
import { useReveal } from "@hooks/useReveal";
import { hasFastWebGL2 } from "@lib/gpu";
import { intrinsicSize } from "@lib/imageSize";
import { subscribeDeviceTilt } from "@lib/tilt";
import { useSfx } from "@hooks/useSfx";
import { dismissModalDialogs, isDrawerOpen, pagePathOf, prefersReducedMotion } from "@lib/pageTransition";
import { projectNotes, projectPath, projectSlug } from "@lib/projectLinks";
import { siteName } from "@lib/seo";

type Project = (typeof projectsData)[number];

/** What a tile opens the dialog from: where its hover preview had got to (0 if it never played) and the tile with its still. */
type TileOpening = { time: number; source: ModalSource };

// ---------------------------------------------------------------------------
// An open project is a page of its own as far as history goes. On a phone the
// dialog fills the screen and reads as one, so Back (an iPhone's edge swipe)
// is how people try to leave it: opening it pushes a history entry over
// /projects, carrying the project's id in its state and its own address
// (/projects/settlex, see projectPath), and Back off that entry closes the
// dialog and leaves the visitor on the gallery, where they were. That address
// is also a page of the static export (app/projects/[id]): followed from
// anywhere, it opens the gallery with SettleX's dialog, and an older
// /projects#settlex link still opens it too, moving to the new address. The
// pushed state spreads the entry it covers, so it keeps that entry's scroll
// key (historyScroll) and Next's own state: Next then treats the push as one
// of its own and leaves the route alone, and the page transitions, which read
// a project's address as /projects (pagePathOf), start nothing.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The dialog's code is split from the page's, so a visit that never opens a
// project never parses it. It is fetched once the page has settled and gone
// idle, or at the first pointer or focus in the gallery, whichever is first,
// so a press almost always finds it here. One that doesn't opens the moment
// it arrives, with the same checks as any open the page makes later (the
// dialog is still wanted), rendered at once (openAtOnce) as those are. No
// React.lazy: a lazy component suspends on its first render even once its
// code is in, so a flushSync open would draw nothing.
// ---------------------------------------------------------------------------

type ProjectModalComponent = typeof import("@components/ProjectModal").default;
/** The dialog, once its code is in; null until then. */
let ProjectModal: ProjectModalComponent | null = null;
let modalLoad: Promise<void> | null = null;
/** Fetches the dialog's code, once (a failed fetch is tried again on the next ask). */
const loadProjectModal = () =>
  (modalLoad ??= import("@components/ProjectModal").then(
    (module) => {
      ProjectModal = module.default;
    },
    (error: unknown) => {
      modalLoad = null;
      throw error;
    },
  ));
const warmProjectModal = () => void loadProjectModal().catch(() => {});
/** After a lift has landed (1100 ms) and the page has settled, as Contact warms its sounds. */
const MODAL_WARM_AFTER_MS = 1600;
/** Runs `then` once the dialog's code is in (never inside the caller, even when it already is); returns its cancel. */
const whenModalLoaded = (then: () => void) => {
  let cancelled = false;
  loadProjectModal().then(
    () => {
      if (!cancelled) then();
    },
    () => {},
  );
  return () => {
    cancelled = true;
  };
};

const PROJECTS_PATH = "/projects";
const PROJECT_STATE_KEY = "project";

/** The project id a history entry's state carries, if it is a project's entry. */
const projectIdOf = (state: unknown) => {
  const id = typeof state === "object" && state !== null ? (state as Record<string, unknown>)[PROJECT_STATE_KEY] : null;
  return typeof id === "string" ? id : null;
};

const projectById = (id: string | null) => (id ? (projectsData.find((project) => project.id === id) ?? null) : null);

/** The address is Projects: the gallery, or a project's own page over it. */
const onProjectsPage = () => pagePathOf(window.location.pathname) === PROJECTS_PATH;

/**
 * The project the address names: its own page (/projects/settlex), or an
 * older #id link (/projects#settlex). Any case, so /projects/CrewS finds CrewS.
 */
const linkedProject = () => {
  const { pathname, hash } = window.location;
  const named = pathname.startsWith(`${PROJECTS_PATH}/`) ? pathname.slice(PROJECTS_PATH.length + 1).replace(/\/$/, "") : hash.replace(/^#/, "");
  let slug: string;
  try {
    slug = decodeURIComponent(named).toLowerCase();
  } catch {
    return null;
  }
  return slug ? (projectsData.find((project) => projectSlug(project) === slug) ?? null) : null;
};

/** The gallery's own address, with whatever query the current one carries. */
const galleryAddress = () => PROJECTS_PATH + window.location.search;

/** A history state with the project's id taken out, everything else (Next's state, the scroll key) kept. */
const withoutProject = (state: unknown) => {
  const rest: Record<string, unknown> = typeof state === "object" && state !== null ? { ...state } : {};
  delete rest[PROJECT_STATE_KEY];
  return rest;
};

/** A project's own address, with whatever query the current one carries. */
const projectAddress = (project: Project) => projectPath(project) + window.location.search;

/** Gives an open project its history entry and its own address. */
const pushProjectEntry = (project: Project) => {
  window.history.pushState({ ...window.history.state, [PROJECT_STATE_KEY]: project.id }, "", projectAddress(project));
};

/**
 * A link's dialog waits this long at most for its tile's still to decode, so
 * the preview frame sets off from the picture rather than from black. Only a
 * direct load can find it still loading.
 */
const STILL_WAIT_MS = 1200;

/** Resolves once the tile's still has decoded (or failed to), or after STILL_WAIT_MS. */
function stillDecoded({ media, poster }: ModalSource) {
  let decoding: Promise<void>;
  if (media instanceof HTMLImageElement) decoding = media.decode();
  else if (poster) {
    const image = new Image();
    image.src = poster;
    decoding = image.decode();
  } else return Promise.resolve();
  return Promise.race([decoding.catch(() => undefined), new Promise<void>((resolve) => window.setTimeout(resolve, STILL_WAIT_MS))]);
}

const placeholderDemoId = "EKGJ-pzSEns";

function getYouTubeId(url: string) {
  const match = url.match(/embed\/([^?&#/]+)/);
  return match?.[1] ?? null;
}

// Bento, in gallery order, by tier. lg: the four flagships in two tall rows
// (7/5, 8/4), the two featured projects 6/6, then two 6×2 anchors (NFT Haven,
// LSTM) each beside four 3×1 tiles. md: the flagships 7/5 twice, then 6/6 pairs.
// Phones: one column at 16:10, Radlet square and SettleX 6:5 like their posters. Each row sums to 12 columns at md
// and lg. Row heights are in px, not rem (the root is 18px here), so each tile
// keeps the shape its thumbnail was designed for. Literal class names keep
// Tailwind's scanner happy.
const SMALL = "aspect-[16/10] md:aspect-auto md:col-span-6 lg:col-span-3";
/**
 * Phones show the first six as cards (the work since 2022); the rest, from NFT
 * Haven on, wait behind one button as a compact list. The bento on md and up
 * ranks them by size instead, so it shows all.
 */
const FEATURED_ON_PHONES = 6;
const EARLIER_OPEN_KEY = "projects:earlier-open";
const subscribeNever = () => () => undefined;
const readEarlierOpen = () => {
  try {
    return sessionStorage.getItem(EARLIER_OPEN_KEY) === "1";
  } catch {
    // Storage blocked (a private window): the list starts closed.
    return false;
  }
};
const ANCHOR = "aspect-[16/10] md:aspect-auto md:col-span-6 lg:col-span-6 lg:row-span-2";
const cardLayout = [
  "aspect-[16/10] md:aspect-auto md:col-span-7 lg:col-span-7", // Monoma
  "aspect-[6/5] md:aspect-auto md:col-span-5 lg:col-span-5", // SettleX: its poster is 6:5
  "aspect-[16/10] md:aspect-auto md:col-span-7 lg:col-span-8", // Sheetah
  "aspect-square md:aspect-auto md:col-span-5 lg:col-span-4", // Radlet
  "aspect-[16/10] md:aspect-auto md:col-span-6 lg:col-span-6", // StakeOverflow
  "aspect-[16/10] md:aspect-auto md:col-span-6 lg:col-span-6", // GSSoC
  ANCHOR, // NFT Haven
  SMALL,
  SMALL,
  SMALL,
  SMALL,
  SMALL,
  SMALL,
  ANCHOR, // LSTM
  SMALL,
  SMALL,
];

/**
 * A project's notes, stack and links as plain text, for a project's own page
 * (see ProjectBrief): what its dialog shows, in the page's HTML from the start,
 * where search engines and a visit without JavaScript find it.
 */
function ProjectBrief({ project }: { project: Project }) {
  return (
    <article className="project-brief" aria-labelledby="project-brief-title">
      <h2 id="project-brief-title">{project.name}</h2>
      <ul>
        {projectNotes(project).map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      {project.tech_stk.length > 0 && <p>Stack: {project.tech_stk.join(", ")}</p>}
      {(project.url !== "#" || project.github !== "#") && (
        <p>
          {project.url !== "#" && <a href={project.url}>Visit {project.name}</a>}
          {project.url !== "#" && project.github !== "#" && " · "}
          {project.github !== "#" && <a href={project.github}>Source on GitHub</a>}
        </p>
      )}
    </article>
  );
}

export default function ProjectsPage({ linkedId = null }: Readonly<{ linkedId?: string | null }>) {
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  // A project's own page (/projects/sheetah, app/projects/[id]) carries the
  // project's brief in its HTML until the page opens a dialog (see
  // ProjectBrief); only while the address still names that project: a Back
  // onto the gallery can bring this page back under /projects.
  const [briefShown, setBriefShown] = useState(linkedId !== null);
  const addressNamesLinked = useSyncExternalStore(subscribeNever, () => linkedProject()?.id === linkedId, () => true);
  const brief = briefShown && addressNamesLinked ? projectById(linkedId) : null;
  const [previewTime, setPreviewTime] = useState(0);
  const [openedFrom, setOpenedFrom] = useState<ModalSource | null>(null);
  // Where the dialog hands focus back on close, for a dialog the page opened itself (see showProject).
  const [returnFocus, setReturnFocus] = useState<HTMLElement | null>(null);
  // Counts the opens, so each mounts a dialog of its own. A project opened
  // again as its last dialog finishes leaving (a press or a step queued behind
  // it, see onDialogGone) would otherwise come back under the same key, and
  // AnimatePresence would keep that dialog, already closed and hidden, rather
  // than mount a new one.
  const [opens, setOpens] = useState(0);
  // The dialog is up, open or still leaving: from the press until its exit has
  // finished and it has unlocked the page.
  const [dialogPresent, setDialogPresent] = useState(false);
  // The same two, current between renders, for the history handlers below.
  const selected = useRef<Project | null>(null);
  const present = useRef(false);
  const modal = useRef<ProjectModalHandle>(null);
  // Each tile, by project id: what it would open the dialog from, measured now.
  const tiles = useRef(new Map<string, () => TileOpening | null>());
  // Close has stepped back off the project's entry and that step hasn't landed yet.
  const backPending = useRef(false);
  // A step onto a project's entry (showWhenGone), or a tile pressed (openProject), while a dialog is still up or leaving: it opens once that one has gone.
  const queuedOpen = useRef<Project | null>(null);
  // A tile pressed while a lift is still bringing the page in: the wait for it to land (openProject), to give up on.
  const landingPress = useRef<(() => void) | null>(null);
  // The state of the last entry of this page seen (Next's state and the scroll key in it), for an entry that comes without one.
  const lastState = useRef<unknown>(null);
  const reduceMotion = useReducedMotion();
  // False once the page is leaving: the copy a page transition keeps on screen
  // as it goes leaves history to the page that replaces it.
  const isPresent = useIsPresent();
  const gallery = useRef<HTMLDivElement>(null);
  // The window's scroll, shared by every tile's media drift.
  const { scrollY } = useScroll();
  // A lift ties the arriving cards' entrance to itself (useLiftEntrance); a
  // direct load keeps the cards' short mount entrance.
  const [arrivingByTransition] = useState(() => {
    const t = getTransition();
    return isInFlight(t) && t.to === "/projects";
  });

  useReveal(gallery);
  useLiftEntrance(gallery);
  const [playTick, { stop: stopTick }] = useSfx("tick");
  const [playOpen] = useSfx("open");

  // Phones: the earlier projects wait behind one button (see EarlierProjects).
  // Remembered for the visit, so coming back to the page finds it as it was left.
  // Read through useSyncExternalStore so the server's closed list hydrates first.
  const earlierStored = useSyncExternalStore(subscribeNever, readEarlierOpen, () => false);
  const [earlierOpenedNow, setEarlierOpenedNow] = useState(false);
  const earlierOpen = earlierStored || earlierOpenedNow;
  const openEarlier = () => {
    setEarlierOpenedNow(true);
    try {
      sessionStorage.setItem(EARLIER_OPEN_KEY, "1");
    } catch {
      // Storage blocked: open for now only.
    }
  };

  // The dialog's "Visit project" rim asks hasFastWebGL2() as it mounts, and
  // the first ask creates a WebGL 2 context to read the renderer: some 25 ms
  // on a phone, inside the tap that opens the first project. Asked once the
  // page has settled and gone idle instead, the answer (kept for the page's
  // life) is ready by then; not during a lift, which a long task would cost
  // frames. Reduced motion never runs the shader, so it never asks. A page a
  // newer transition is already taking away again never asks either.
  useEffect(() => {
    const container = gallery.current;
    if (prefersReducedMotion() || !container) return;
    let cancel = () => {};
    const stop = whenSettled(container, () => {
      const warm = () => void hasFastWebGL2();
      if ("requestIdleCallback" in window) {
        const idle = window.requestIdleCallback(warm, { timeout: 2000 });
        cancel = () => window.cancelIdleCallback(idle);
        return;
      }
      // Safari has no idle callback: after the next frame rather than inside it.
      let timer = 0;
      const frame = requestAnimationFrame(() => {
        timer = window.setTimeout(warm, 0);
      });
      cancel = () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
      };
    });
    return () => {
      stop();
      cancel();
    };
  }, []);

  // The dialog's code, fetched a beat after the page has landed, when the
  // main thread is idle: clear of the lift and of the first paint's images
  // (see loadProjectModal). A press or a hover fetches it sooner.
  useEffect(() => {
    const container = gallery.current;
    if (!container) return;
    let cancel = () => {};
    const stop = whenSettled(container, () => {
      const timer = window.setTimeout(() => {
        if (!("requestIdleCallback" in window)) {
          warmProjectModal();
          return;
        }
        const idle = window.requestIdleCallback(warmProjectModal, { timeout: 2000 });
        cancel = () => window.cancelIdleCallback(idle);
      }, MODAL_WARM_AFTER_MS);
      cancel = () => window.clearTimeout(timer);
    });
    return () => {
      stop();
      cancel();
    };
  }, []);

  const registerTile = useCallback((id: string, describe: () => TileOpening | null) => {
    tiles.current.set(id, describe);
    return () => {
      if (tiles.current.get(id) === describe) tiles.current.delete(id);
    };
  }, []);

  // `returnTo`: a dialog the page opens itself (a link, a reload, a history
  // step, a #id followed in) was invoked by nothing on the page, so it names
  // the tile for the dialog to hand focus back to on close, where the visitor
  // is left; focus as it opens is only on the page, on the <main> a page
  // transition focuses, or wherever an earlier close left it. A tile's own
  // press names none: the dialog goes back to what had focus (the tile).
  const showProject = (project: Project, time: number, source: ModalSource | null, returnTo: HTMLElement | null = null) => {
    setBriefShown(false);
    selected.current = project;
    present.current = true;
    setSelectedProject(project);
    setPreviewTime(time);
    setOpenedFrom(source);
    setReturnFocus(returnTo);
    setDialogPresent(true);
    setOpens((count) => count + 1);
  };

  // A dialog the page opens later, by itself (a press or a step that waited
  // for a dialog to leave or a lift to land, a link's once its still has
  // decoded), first checks that it is still wanted: never over a page that
  // is leaving, nor over the drawer. An open is only
  // state, though: React rendered it in a task of its own, and the dialog
  // locked the page and went modal (showModal, in its effect) in another, a
  // frame or two on. A link followed or the drawer opened in between got past
  // the checks, and the project opened over the leaving page or the drawer;
  // meanwhile the dialog stood in the page unopened, drawn over it but not
  // modal, its preview frame at rest in the panel rather than on the tile.
  // Rendered at once (flushSync), the dialog is in the page, open and modal,
  // in the same task as the checks, before any input can come between. A
  // press or a history step that opens one straight away needs none of
  // this: React renders what input asks for, effects and all, before the next.
  const openAtOnce = (open: () => void) => flushSync(open);

  // A tap, a click or a key on a tile. A dialog closed from outside (a back
  // swipe the browser animated itself) is hidden at once and has let the page
  // go, but it is still mounted for its exit: a tile pressed meanwhile opens
  // once that one has gone (onDialogGone), from the tile as it stands then, so
  // two never overlap. Its entry goes on now, so the address already names
  // it; a second press before it opens takes the first one's place, entry and
  // all.
  //
  // A lift still bringing the page in takes presses too (the arriving sheet
  // is live as it moves). Opened then, the dialog locked the page at the top,
  // where the sheet is framed in flight, rather than at the offset it lands
  // at, so closing it left the visitor at the top of the gallery, its frame
  // flying home to a tile now off screen. The press opens once the lift has
  // landed (whenSettled) instead, from the tile as it stands then, handing
  // focus back to it (the landing may have focused the page's <main>). Its
  // entry waits too, so a Back before then still goes back the way the lift
  // came. A later press takes its place; with the drawer opened meanwhile, or
  // the page leaving again, it never opens.
  const openProject = (project: Project, time: number, source: ModalSource, returnTo: HTMLElement | null = null) => {
    landingPress.current?.();
    landingPress.current = null;
    if (present.current) {
      const queued = queuedOpen.current;
      queuedOpen.current = project;
      const top = projectIdOf(window.history.state);
      if (backPending.current || top === project.id) return;
      if (queued && top === queued.id) window.history.replaceState({ ...window.history.state, [PROJECT_STATE_KEY]: project.id }, "", projectAddress(project));
      else pushProjectEntry(project);
      return;
    }
    const container = gallery.current;
    const t = getTransition();
    if (container && isInFlight(t) && t.to === layerPathOf(container)) {
      landingPress.current = whenSettled(container, () => {
        landingPress.current = null;
        const opening = tiles.current.get(project.id)?.();
        if (opening && !present.current && !isDrawerOpen()) openAtOnce(() => openProject(project, opening.time, opening.source, opening.source.tile));
      });
      return;
    }
    // The dialog's code isn't in yet: the press opens the moment it is, from
    // the tile as it stands then, if nothing else was asked for meanwhile (a
    // later press takes its place; the drawer, or a page leaving, wins).
    if (!ProjectModal) {
      landingPress.current = whenModalLoaded(() => {
        landingPress.current = null;
        const t = getTransition();
        if (present.current || isDrawerOpen() || !onProjectsPage() || (isInFlight(t) && t.from === PROJECTS_PATH)) return;
        const opening = tiles.current.get(project.id)?.();
        openAtOnce(() => openProject(project, opening?.time ?? time, opening?.source ?? source, returnTo));
      });
      return;
    }
    showProject(project, time, source, returnTo);
    playOpen();
    // Not while Close's step back off the last project's entry is still on
    // its way: that step would take this entry off again. The popstate it
    // lands with pushes it instead.
    if (!backPending.current && projectIdOf(window.history.state) !== project.id) pushProjectEntry(project);
  };

  // Close, Escape, the backdrop, or a history step that has already left the
  // entry. With the project's own entry still on top (the first three), step
  // back off it, so the next Back leaves Projects as it would have before the
  // dialog opened, and Forward opens the project again. Once, however many
  // closes are asked for on the way out. A Back, a page left through history,
  // or a step onto another project's entry (a #id followed in, Back or
  // Forward onto one) has already moved off it: nothing to undo.
  const closeProject = () => {
    const closing = selected.current;
    selected.current = null;
    setSelectedProject(null);
    if (backPending.current || !onProjectsPage() || !closing || projectIdOf(window.history.state) !== closing.id) return;
    backPending.current = true;
    window.history.back();
  };

  // A history step has already left the open dialog's entry: it goes, and
  // closeProject finds nothing to step back off. An iPhone's edge swipe (or
  // any back gesture the browser animated itself) has already shown the
  // gallery coming back: the dialog goes at once, as it does when such a
  // swipe leaves the page. Otherwise it closes as Close would, its frame
  // going home to the tile.
  const dismissProject = (event: PopStateEvent) => {
    if ((event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition) dismissModalDialogs();
    else if (modal.current) modal.current.close();
    else closeProject();
  };

  // A step onto a project's entry (or an older #id followed in) while a dialog is
  // up: the project opens once that dialog has gone (onDialogGone), so two
  // never overlap. One still open is another project's, on an entry history
  // has just left: it closes now, so the dialog on screen is always the one
  // the address names, and Back always closes what is shown.
  const showWhenGone = (project: Project, event: PopStateEvent) => {
    queuedOpen.current = project;
    if (selected.current) dismissProject(event);
  };

  // Forward onto a project's entry: it opens again, from its tile if that is
  // on screen (where Back left it), else in place.
  const reopenProject = (project: Project) => {
    // The dialog's code isn't in yet (a step soon after a load): it opens the
    // moment it is, if the entry still names the project and nothing else was
    // asked for meanwhile.
    if (!ProjectModal) {
      whenModalLoaded(() => {
        const stillNamed = onProjectsPage() && projectIdOf(window.history.state) === project.id;
        if (stillNamed && !present.current && !isDrawerOpen() && !isInFlight(getTransition())) openAtOnce(() => reopenProject(project));
      });
      return;
    }
    const opening = tiles.current.get(project.id)?.() ?? null;
    showProject(project, opening?.time ?? 0, opening?.source ?? null, opening?.source.tile ?? null);
    playOpen();
  };

  // A link to a project (/projects/settlex, or an older /projects#settlex), a reload of one, or a history
  // step back onto one from another page (a page still leaving that is
  // brought back included): it opens once the page has landed. A tile
  // off-screen is brought to the middle of the view first, so the dialog
  // grows from it and closes back into it (there the visitor stays, by the
  // project they came for). A link from elsewhere also puts the bare
  // /projects under the project's entry, so Back (or Close) lands on the
  // gallery rather than leaving the site; a reload or a step back onto the
  // project's own entry already has it. `isCancelled` is asked before any of
  // that and again once the still has decoded.
  const openLinkedProject = useEffectEvent(async (project: Project, isCancelled: () => boolean) => {
    const describe = tiles.current.get(project.id);
    const first = describe?.();
    if (!describe || !first || present.current || isCancelled()) return;
    if (!first.source.onScreen) first.source.tile.scrollIntoView({ block: "center", behavior: "instant" });
    // The dialog's code comes in alongside (a failed fetch leaves the project closed).
    await Promise.all([stillDecoded(first.source), loadProjectModal().catch(() => {})]);
    const opening = describe();
    if (isCancelled() || present.current || !opening || !ProjectModal) return;
    // The page is live while the still decodes (up to STILL_WAIT_MS). A link
    // followed or a step taken meanwhile is taking the page away, though the
    // address and isPresent only move once its route commits: nothing opens
    // over it, and history moves on with the transition. The drawer opened
    // meanwhile was asked for last: it stays on top and alone, and the address
    // stops naming the project, as onDialogGone leaves one that waited.
    const t = getTransition();
    if (isInFlight(t) && t.from === PROJECTS_PATH) return;
    const ownEntry = projectIdOf(window.history.state) === project.id;
    if (isDrawerOpen()) {
      if (!ownEntry) window.history.replaceState(withoutProject(window.history.state), "", galleryAddress());
      else if (!backPending.current) {
        backPending.current = true;
        window.history.back();
      }
      return;
    }
    if (!ownEntry) {
      window.history.replaceState(withoutProject(window.history.state), "", galleryAddress());
      pushProjectEntry(project);
    }
    openAtOnce(() => showProject(project, opening.time, opening.source, opening.source.tile));
  });

  // Back and Forward between /projects and a project's entry (the page
  // transitions see the same path and do nothing). Leaving for another page
  // is theirs: they close the dialog on the way (dismissModalDialogs), and
  // closeProject then finds the entry already left.
  const onHistoryStep = useEffectEvent((event: PopStateEvent) => {
    const ownStep = backPending.current;
    backPending.current = false;
    if (!isPresent || !onProjectsPage()) return;
    const open = selected.current;
    const project = projectById(projectIdOf(window.history.state));
    if (ownStep) {
      // Close's step back landed. A project opened in the meantime gets its entry now.
      if (open) {
        if (open.id !== project?.id) pushProjectEntry(open);
      } else if (project) {
        // It landed on another project's entry: one a #id followed in while
        // a dialog was open left underneath. Close goes on back to the
        // gallery, so the address never names a project that isn't open, and
        // Forward still opens them again in turn.
        backPending.current = true;
        window.history.back();
      }
      return;
    }
    if (window.history.state !== null) lastState.current = window.history.state;
    // An older #id link followed within the page (an edited address, an
    // in-page link): the browser has added an entry with no state at all, so
    // it is made the project's own entry here, at the project's own address,
    // with the state of the entry it was followed from, and opens as a link does.
    const followed = window.history.state === null ? linkedProject() : null;
    if (followed && lastState.current !== null) {
      window.history.replaceState({ ...withoutProject(lastState.current), [PROJECT_STATE_KEY]: followed.id }, "", projectAddress(followed));
      if (open?.id === followed.id) return;
      if (present.current) showWhenGone(followed, event);
      else void openLinkedProject(followed, () => projectIdOf(window.history.state) !== followed.id);
      return;
    }
    if (!project) {
      queuedOpen.current = null;
      if (open) dismissProject(event);
      return;
    }
    if (open?.id === project.id) return;
    if (present.current) showWhenGone(project, event);
    else reopenProject(project);
  });

  useEffect(() => {
    const listener = (event: PopStateEvent) => onHistoryStep(event);
    window.addEventListener("popstate", listener);
    return () => window.removeEventListener("popstate", listener);
  }, []);

  // A press still waiting for a lift to land goes with the page.
  useEffect(() => () => landingPress.current?.(), []);

  useEffect(() => {
    if (isPresent && window.history.state !== null) lastState.current = window.history.state;
    const project = isPresent ? linkedProject() : null;
    const container = gallery.current;
    if (!project || !container) return;
    let cancelled = false;
    // Also given up once history has moved off the project's entry: a Back
    // pressed while a lift is still bringing the page in lands on the bare
    // /projects before this runs, and opening then would put the entry back
    // and undo that Back.
    const stop = whenSettled(container, () => void openLinkedProject(project, () => cancelled || linkedProject()?.id !== project.id));
    return () => {
      cancelled = true;
      stop();
    };
  }, [isPresent]);

  // The dialog's leave has finished. A step or a press that came while it was
  // up or leaving opens its project now, a frame on, once this one is gone.
  // The page is live while it waits, so the visitor may have asked for
  // something else since. The navigation drawer opened meanwhile was asked
  // for last: it stays on top and alone, and the project's entry, put on for
  // it, is stepped back off, so the address never names a project that isn't
  // open. A page transition under way is taking the page away (a link
  // followed meanwhile): nothing opens over it, and history has moved on, or
  // is about to, with the transition.
  const onDialogGone = () => {
    present.current = false;
    setDialogPresent(false);
    const queued = queuedOpen.current;
    queuedOpen.current = null;
    if (!queued) return;
    window.requestAnimationFrame(() => {
      if (present.current || projectIdOf(window.history.state) !== queued.id || isInFlight(getTransition())) return;
      if (!isDrawerOpen()) {
        openAtOnce(() => reopenProject(queued));
        return;
      }
      if (backPending.current) return;
      backPending.current = true;
      window.history.back();
    });
  };

  // While a project is open the tab (and the history menu's entry) names it.
  // Next puts the page's own <title> back once after hydration (a new
  // element), which a link's dialog opens before: whatever the page's title
  // becomes while the project is open is the one to put back, and the
  // project's goes on top again. Put back on close only if it is still the
  // project's: a page left with the dialog open has its own title by then.
  useEffect(() => {
    if (!selectedProject) return;
    const title = `${selectedProject.name} | Projects | ${siteName}`;
    let previous = document.title;
    document.title = title;
    const keep = new MutationObserver(() => {
      if (!document.title || document.title === title) return;
      previous = document.title;
      document.title = title;
    });
    keep.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      keep.disconnect();
      if (document.title === title) document.title = previous;
    };
  }, [selectedProject]);

  return (
    <main
      className="nav-gap min-h-[100dvh] overflow-y-auto overflow-x-hidden bg-[#07090d] text-white"
      // A press or focus anywhere on the page fetches the dialog's code, if the idle warm-up hasn't.
      onPointerDown={warmProjectModal}
      onFocus={warmProjectModal}
    >
      <div className="mx-auto max-w-[1500px] px-5 pb-[calc(7rem+env(safe-area-inset-bottom))] pt-20 sm:px-10 sm:pb-24 sm:pt-14 lg:px-14 lg:pt-16">
        <header className="max-w-3xl">
          <LiftHeading className={`text-display leading-[0.95] tracking-[-0.045em] ${spaceBoards.className}`}>
            Projects
          </LiftHeading>
          <p className={`mt-5 max-w-xl text-body leading-[1.6] text-white/65 ${tasaOrbiter.className}`}>
            A selection of web products, open-source tools, and experiments across engineering, community, and Web3.
          </p>
        </header>
        {brief && <ProjectBrief project={brief} />}

        <section className="mt-10 sm:mt-14" aria-label="Project gallery">
          <div ref={gallery} className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-12 md:grid-rows-[256px_320px_repeat(6,208px)] lg:grid-rows-[448px_480px_400px_repeat(4,192px)]">
            {projectsData.map((project, index) => (
              // The grid cell carries the scroll reveal and the lift entrance; the card inside keeps its own motion.
              <div
                key={("id" in project && project.id) || project.name}
                data-reveal
                className={`min-h-0 ${cardLayout[index] ?? SMALL} ${index >= FEATURED_ON_PHONES ? "max-md:hidden" : ""}`}
              >
                <ProjectTile
                  project={project}
                  eager={index < 2}
                  reduceMotion={Boolean(reduceMotion)}
                  mountEntrance={!arrivingByTransition}
                  scrollY={scrollY}
                  holdDepth={dialogPresent}
                  register={registerTile}
                  onOpen={(time, source) => openProject(project, time, source)}
                  onHoverStart={() => {
                    // A pointer on a tile is the surest sign a press is coming.
                    warmProjectModal();
                    playTick();
                  }}
                  onHoverEnd={stopTick}
                />
              </div>
            ))}
          </div>
          <EarlierProjects
            projects={projectsData.slice(FEATURED_ON_PHONES)}
            open={earlierOpen}
            onOpenList={openEarlier}
            reduceMotion={Boolean(reduceMotion)}
            onOpenProject={(project, source) => openProject(project, 0, source)}
          />
        </section>
      </div>

      <AnimatePresence onExitComplete={onDialogGone}>
        {selectedProject && ProjectModal && (
          <ProjectModal
            ref={modal}
            key={`${("id" in selectedProject && selectedProject.id) || selectedProject.name}:${opens}`}
            project={selectedProject}
            startAt={previewTime}
            source={openedFrom}
            returnFocus={returnFocus}
            handleClose={closeProject}
          />
        )}
      </AnimatePresence>
    </main>
  );
}

const TILT_MAX_DEG = 3;
const TILT_PERSPECTIVE_PX = 1000;
const TILT_SPRING = { stiffness: 220, damping: 24, mass: 0.6 };
const SHEEN_SPRING = { stiffness: 180, damping: 26 };
const FINE_HOVER_QUERY = "(hover: hover) and (pointer: fine)";
// One MediaQueryList per page, not one per pointermove.
let fineHoverQuery: MediaQueryList | null = null;
const hasFineHover = () => (fineHoverQuery ??= window.matchMedia(FINE_HOVER_QUERY)).matches;

/** Touch screens: the device's tilt turns the cards on screen as a pointer would (lib/tilt.ts). */
const TOUCH_TILT_QUERY = "(hover: none) and (pointer: coarse) and (prefers-reduced-motion: no-preference)";
/** The light under a phone's tilt: dimmer than a pointer's, as nothing is pointing at it. */
const TOUCH_SHEEN_OPACITY = 0.75;
/** Tilt change a card answers (0.12deg of its 3deg): finer, a phone merely held would keep its springs running. */
const TOUCH_TILT_STEP = 0.04;

/**
 * Fine-pointer hover: the card tilts toward the pointer (up to 3deg) and a
 * faint light follows it. On touch screens the device's tilt does the same for
 * the cards in view. Springs on transform and opacity; nothing under reduced motion.
 * `held` (the project dialog is up) freezes a phone's tilt where it is: the
 * cards stay put under the dialog's blur (which would otherwise repaint with
 * every turn), and the closing dialog lands back on the tile as it left it.
 */
function useCardTilt(reduceMotion: boolean, tileRef: RefObject<HTMLElement | null>, held: boolean) {
  const rotateX = useSpring(0, TILT_SPRING);
  const rotateY = useSpring(0, TILT_SPRING);
  const sheenX = useMotionValue(0);
  const sheenY = useMotionValue(0);
  const sheenOpacity = useSpring(0, SHEEN_SPRING);
  // 0 leaves the perspective out of the transform entirely, so a card at rest
  // (and every card on touch or reduced motion) keeps `transform: none`.
  const perspective = useMotionValue(0);
  const bounds = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

  // Drop the perspective once the pointer has left and the tilt has sprung back flat.
  const releaseWhenFlat = () => {
    if (!bounds.current && rotateX.get() === 0 && rotateY.get() === 0) perspective.set(0);
  };
  useMotionValueEvent(rotateX, "animationComplete", releaseWhenFlat);
  useMotionValueEvent(rotateY, "animationComplete", releaseWhenFlat);

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (reduceMotion || event.pointerType !== "mouse" || !hasFineHover()) return;
    const card = event.currentTarget;
    // Layout size and the untilted box: the tilt itself never feeds back into the pointer maths.
    if (!bounds.current) {
      const rect = card.getBoundingClientRect();
      bounds.current = {
        left: rect.left + (rect.width - card.offsetWidth) / 2,
        top: rect.top + (rect.height - card.offsetHeight) / 2,
        width: card.offsetWidth,
        height: card.offsetHeight,
      };
      perspective.set(TILT_PERSPECTIVE_PX);
    }
    const { left, top, width, height } = bounds.current;
    const x = Math.min(Math.max(event.clientX - left, 0), width);
    const y = Math.min(Math.max(event.clientY - top, 0), height);
    rotateY.set(((x / width) * 2 - 1) * TILT_MAX_DEG);
    rotateX.set(-((y / height) * 2 - 1) * TILT_MAX_DEG);
    sheenX.set(x);
    sheenY.set(y);
    sheenOpacity.set(1);
  };

  const onPointerLeave = () => {
    bounds.current = null;
    rotateX.set(0);
    rotateY.set(0);
    sheenOpacity.set(0);
    releaseWhenFlat();
  };

  // Kept in a layout effect, as useMediaDepth's: set before the dialog's own effects run.
  const heldRef = useRef(held);
  // Catches up on whether the card is in view, once the dialog has gone.
  const syncTouchTilt = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    heldRef.current = held;
    if (!held) syncTouchTilt.current?.();
  }, [held]);

  // Touch: only while the card is on screen, so off-screen cards keep `transform: none`.
  useEffect(() => {
    const tile = tileRef.current;
    const query = window.matchMedia(TOUCH_TILT_QUERY);
    if (!tile || reduceMotion || !query.matches) return;
    let stop: (() => void) | null = null;
    let visible = false;
    const settle = () => {
      stop?.();
      stop = null;
      rotateX.set(0);
      rotateY.set(0);
      sheenOpacity.set(0);
      if (rotateX.get() === 0 && rotateY.get() === 0) perspective.set(0);
    };
    // Under the dialog the page is pinned and cards scroll out of view: they hold until it has gone.
    const sync = () => {
      if (heldRef.current) return;
      if (!visible) return settle();
      if (stop) return;
      stop = subscribeDeviceTilt(({ x, y }) => {
        if (bounds.current || heldRef.current) return;
        const width = tile.offsetWidth;
        const height = tile.offsetHeight;
        perspective.set(TILT_PERSPECTIVE_PX);
        rotateY.set(x * TILT_MAX_DEG);
        rotateX.set(-y * TILT_MAX_DEG);
        sheenX.set(((x + 1) / 2) * width);
        sheenY.set(((y + 1) / 2) * height);
        sheenOpacity.set(Math.min(1, Math.hypot(x, y) * 1.6) * TOUCH_SHEEN_OPACITY);
      }, TOUCH_TILT_STEP);
    };
    syncTouchTilt.current = sync;
    const viewer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    viewer.observe(tile);
    return () => {
      syncTouchTilt.current = null;
      viewer.disconnect();
      settle();
    };
  }, [reduceMotion, tileRef, perspective, rotateX, rotateY, sheenX, sheenY, sheenOpacity]);

  return { rotateX, rotateY, perspective, sheenX, sheenY, sheenOpacity, onPointerMove, onPointerLeave };
}

// Media depth: the media shifts against the tilt (a fine pointer's, or a phone's)
// and drifts inside its frame as the page scrolls, so it reads as sitting behind
// the tile's glass. The frame, title, chips and brief panel never move.
const DEPTH_QUERY = "(prefers-reduced-motion: no-preference)";
// The room that needs, under the same query: 8px either side for the tilt shift,
// and 6px plus the drift's reach above and below (.project-tile is a size container,
// so 6cqh is 6% of the tile). Contained thumbnails need none: their edges are soft.
const MEDIA_OVERSCAN =
  "motion-safe:-inset-x-[8px] motion-safe:inset-y-[calc(-6px_-_min(6cqh,24px))]";
/** At full tilt, against it. */
const POINTER_SHIFT_PX = { x: 8, y: 6 };
/** The drift's reach either side of centre: 6% of the tile's height, at most 24px. */
const DRIFT_SHARE = 0.06;
const DRIFT_MAX_PX = 24;
/** A contained thumbnail's blurred backdrop sits further back and moves less. */
const BACKDROP_RATE = { pointer: 0.4, drift: 0.5 };
const WILL_CHANGE_IDLE_MS = 150;
let depthQuery: MediaQueryList | null = null;
const getDepthQuery = () => (depthQuery ??= window.matchMedia(DEPTH_QUERY));

/**
 * The tile's media layers: `front` moves the media, `back` a contained
 * thumbnail's blurred backdrop. The pointer shift comes from the tilt's own
 * springs; the drift runs from -reach as the tile enters at the bottom of the
 * view to +reach as it leaves at the top, measured from layout offsets (no lift
 * or depth transform touches them). A lift's arriving page drifts as it will
 * stand once settled (a framed sheet at its arrival offset); an exiting page
 * keeps its last frame while the window scrolls on underneath it. Transforms
 * only, with will-change just while they move; reduced motion leaves the media
 * where it is. The tile's layout is read once it is
 * placed and again only when something could have moved it (a resize, late
 * fonts or images), so a scroll event reads nothing but the scroll offset.
 * `held` (the project dialog is up) keeps the drift where it is until the
 * dialog has gone.
 */
function useMediaDepth(
  tileRef: RefObject<HTMLElement | null>,
  tilt: { rotateX: MotionValue<number>; rotateY: MotionValue<number> },
  scrollY: MotionValue<number>,
  held: boolean
) {
  const isPresent = useIsPresent();
  const presentRef = useRef(isPresent);
  const enabled = useRef(false);
  const drift = useMotionValue(0);
  const willChange = useMotionValue("auto");
  const idleTimer = useRef<number | null>(null);
  // The tile's layout offsets and sizes (no lift or depth transform touches them) and the view's height.
  const layout = useRef<{ top: number; height: number; clientHeight: number; viewport: number } | null>(null);
  // Kept in a layout effect, so it is set before the dialog's own effect locks the page.
  const heldRef = useRef(held);

  useLayoutEffect(() => {
    presentRef.current = isPresent;
  }, [isPresent]);

  useLayoutEffect(() => {
    heldRef.current = held;
  }, [held]);

  const measureLayout = useCallback(() => {
    const tile = tileRef.current;
    if (!tile || !presentRef.current || !enabled.current) return;
    layout.current = {
      top: layoutTop(tile),
      height: tile.offsetHeight,
      clientHeight: tile.clientHeight,
      viewport: window.innerHeight,
    };
  }, [tileRef]);

  const measureDrift = useCallback(() => {
    const tile = tileRef.current;
    if (!tile || !presentRef.current) return;
    if (!enabled.current) {
      drift.set(0);
      return;
    }
    // The project dialog pins the page at scrollY 0 under it: the media holds
    // where it was, so the preview frame lands back on it as the visitor left it.
    if (heldRef.current) return;
    if (!layout.current) measureLayout();
    const box = layout.current;
    if (!box) return;
    const t = getTransition();
    const scroll = isInFlight(t) && t.to === layerPathOf(tile) ? (t.arrivalScrollY ?? window.scrollY) : window.scrollY;
    const progress = (scroll + box.viewport - box.top) / (box.viewport + box.height);
    const reach = Math.min(box.clientHeight * DRIFT_SHARE, DRIFT_MAX_PX);
    drift.set((Math.min(Math.max(progress, 0), 1) * 2 - 1) * reach);
  }, [drift, measureLayout, tileRef]);

  const remeasure = useCallback(() => {
    measureLayout();
    measureDrift();
  }, [measureDrift, measureLayout]);

  const pointerX = (rotateY: number) => (enabled.current ? (-rotateY / TILT_MAX_DEG) * POINTER_SHIFT_PX.x : 0);
  const pointerY = (rotateX: number) => (enabled.current ? (rotateX / TILT_MAX_DEG) * POINTER_SHIFT_PX.y : 0);
  const frontX = useTransform(tilt.rotateY, pointerX);
  const frontY = useTransform([tilt.rotateX, drift], ([rotateX, offset]: number[]) => pointerY(rotateX) + offset);
  const backX = useTransform(tilt.rotateY, (rotateY) => pointerX(rotateY) * BACKDROP_RATE.pointer);
  const backY = useTransform(
    [tilt.rotateX, drift],
    ([rotateX, offset]: number[]) => pointerY(rotateX) * BACKDROP_RATE.pointer + offset * BACKDROP_RATE.drift
  );

  const releaseWhenIdle = useCallback(() => {
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => {
      idleTimer.current = null;
      willChange.set("auto");
    }, WILL_CHANGE_IDLE_MS);
  }, [willChange]);
  const markMoving = () => {
    if (willChange.get() !== "transform") willChange.set("transform");
    releaseWhenIdle();
  };
  useMotionValueEvent(frontX, "change", markMoving);
  useMotionValueEvent(frontY, "change", markMoving);
  // A remount (Strict Mode) mid-move still lets go of will-change.
  useEffect(() => {
    if (willChange.get() !== "auto") releaseWhenIdle();
    return () => {
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
      idleTimer.current = null;
    };
  }, [releaseWhenIdle, willChange]);

  useMotionValueEvent(scrollY, "change", measureDrift);

  // Let go once the dialog has gone. Its own cleanup has unlocked the page and
  // restored the scroll by now (a removed component's effects clean up before
  // any effect runs), so this catches up on whatever moved while it held, such
  // as a resize; a tile that was never held measures nothing here.
  const wasHeld = useRef(false);
  useEffect(() => {
    if (held) wasHeld.current = true;
    else if (wasHeld.current) {
      wasHeld.current = false;
      remeasure();
    }
  }, [held, remeasure]);

  // Once the page stands where it will be seen, and again whenever the query flips.
  // After the transforms above: they subscribe to `drift` in their own layout effects.
  useLayoutEffect(() => {
    const tile = tileRef.current;
    if (!tile) return;
    const query = getDepthQuery();
    const sync = () => {
      enabled.current = query.matches;
      remeasure();
    };
    query.addEventListener("change", sync);
    // A resize that leaves scrollY alone (devtools, window snapping) still moves the tiles.
    window.addEventListener("resize", remeasure);
    // So do the tile or its page changing size, and fonts or images that load
    // late and reflow the page above it.
    const resizes = new ResizeObserver(remeasure);
    resizes.observe(tile);
    const page = tile.closest("[data-page]");
    if (page) resizes.observe(page);
    document.fonts.addEventListener("loadingdone", remeasure);
    window.addEventListener("load", remeasure);
    const stopWaiting = whenPlaced(tile, sync);
    return () => {
      stopWaiting();
      query.removeEventListener("change", sync);
      window.removeEventListener("resize", remeasure);
      resizes.disconnect();
      document.fonts.removeEventListener("loadingdone", remeasure);
      window.removeEventListener("load", remeasure);
      // The transforms drop their pending update as they unsubscribe, so a remount
      // (Strict Mode) must measure a change again.
      drift.jump(0);
    };
  }, [drift, remeasure, tileRef]);

  return {
    front: { x: frontX, y: frontY, willChange },
    back: { x: backX, y: backY, willChange },
  };
}

function ProjectTile({
  project,
  eager,
  reduceMotion,
  mountEntrance,
  scrollY,
  holdDepth,
  register,
  onOpen,
  onHoverStart,
  onHoverEnd,
}: {
  project: Project;
  /**
   * One of the first two tiles, in view on every layout as the page opens (the
   * first is its LCP): its pictures load at once. The rest wait until they near
   * the view, and decode off the main thread. Video posters can't wait: a
   * <video> fetches its poster at once.
   */
  eager: boolean;
  reduceMotion: boolean;
  /** Direct load: the short entrance on mount. A lift brings the cards in itself. */
  mountEntrance: boolean;
  scrollY: MotionValue<number>;
  /** The project dialog is up: the media's drift holds where it is. */
  holdDepth: boolean;
  /** Lets the page open the dialog from this tile itself (a project's link, Forward); returns the cleanup. */
  register: (id: string, describe: () => TileOpening | null) => () => void;
  /** Gets where the hover preview had got to (0 if it never played) and the tile with its still. */
  onOpen: (previewTime: number, source: ModalSource) => void;
  onHoverStart: () => void;
  onHoverEnd: () => void;
}) {
  const tileRef = useRef<HTMLButtonElement>(null);
  const previewVideo = useRef<HTMLVideoElement>(null);
  const stillImage = useRef<HTMLImageElement>(null);
  const tilt = useCardTilt(reduceMotion, tileRef, holdDepth);
  const depth = useMediaDepth(tileRef, tilt, scrollY, holdDepth);
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const hasDedicatedPreview = project.gif !== "video-to-be-added.webm";
  const youtubeId = getYouTubeId(project.video);
  const hasVideoThumbnail = Boolean(youtubeId && youtubeId !== placeholderDemoId && !thumbnailFailed);
  const thumbnail = "thumbnail" in project ? project.thumbnail : undefined;
  const thumbLoop = "thumbLoop" in project ? project.thumbLoop : undefined;
  const posterText = "posterText" in project ? project.posterText : undefined;
  const logo = "logo" in project ? project.logo : undefined;
  const titleLines = "titleLines" in project ? project.titleLines : undefined;
  const hero = "hero" in project ? (project.hero as HeroBrand) : undefined;
  const posterTextId = useId();
  const showsThumbnail = Boolean(thumbnail && !thumbnailFailed);
  const videoPoster = `/images/project-assets/${project.gif.replace(/\.webm$/, ".poster.webp")}`;
  const youtubeStill = `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`;
  // The still the tile shows, already decoded: the dialog's preview starts on it.
  const still = showsThumbnail ? thumbnail : hasDedicatedPreview ? videoPoster : hasVideoThumbnail ? youtubeStill : undefined;
  const lazy = eager ? {} : ({ loading: "lazy", decoding: "async" } as const);
  // The clips are 5-16 MB each, so a tile fetches its own only on the first hover
  // or keyboard focus, and never on touch screens or under reduced motion.
  const playPreview = () => {
    const video = previewVideo.current;
    // Read live as well: useReducedMotion only captures the setting at mount.
    if (!video || reduceMotion || prefersReducedMotion() || !hasFineHover()) return;
    if (!video.src) video.src = `/images/project-assets/${project.gif}`;
    video.play().catch(() => undefined);
  };

  const startPreview = () => {
    playPreview();
    onHoverStart();
  };

  const stopPreview = () => {
    previewVideo.current?.pause();
    onHoverEnd();
  };

  // Keyboard focus previews the tile silently; the tick is for pointer hover.
  // Pointer focus (a click, or focus handed back by a closed modal) leaves it to hover.
  const startFocusPreview = (event: FocusEvent<HTMLElement>) => {
    if (event.currentTarget.matches(":focus-visible")) playPreview();
  };

  const stopFocusPreview = () => {
    previewVideo.current?.pause();
  };

  // The tile and its still as they stand now, for the dialog's preview frame to start from.
  const describe = (): TileOpening | null => {
    const tile = tileRef.current;
    if (!tile) return null;
    const media = hero ? null : hasDedicatedPreview && !showsThumbnail ? previewVideo.current : stillImage.current;
    return {
      // An unplayed preview has no src, so its currentTime reads 0.
      time: previewVideo.current?.currentTime ?? 0,
      source: {
        tile,
        media,
        poster: still ?? null,
        strength: media ? parseFloat(getComputedStyle(dimmedBy(media)).opacity) : 1,
        onScreen: isOnScreen(tile.getBoundingClientRect()),
        // A flagship's hero is composed in the page (footage, scrim, brand type):
        // the dialog's frame carries a copy of it rather than a still.
        composite: hero ? tile.querySelector<HTMLElement>(".project-hero") : null,
        title: tile.querySelector<HTMLElement>(".tile-title-lift"),
      },
    };
  };
  // Every commit, so the page always asks with what the tile shows now.
  useLayoutEffect(() => register(project.id, describe));

  return (
    <motion.button
      ref={tileRef}
      type="button"
      aria-haspopup="dialog"
      // A flagship's hero copy is on screen (ProjectHero), so its name says it, then the
      // project's: a name must hold the words a sighted visitor reads (WCAG 2.5.3).
      aria-label={hero && posterText ? `${posterText} ${project.name}` : `Open ${project.name}`}
      aria-describedby={posterText && showsThumbnail && !hero ? posterTextId : undefined}
      // A designed poster's two-line name sets smaller on short tiles (see globals.css).
      data-long-name={posterText && showsThumbnail && project.name.length > LONG_NAME_CHARS ? "" : undefined}
      className="project-tile group relative h-full min-h-0 w-full overflow-hidden rounded-[1.1rem] border border-white/10 bg-[#10141c] text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
      initial={reduceMotion || !mountEntrance ? false : { opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
      whileHover={reduceMotion ? undefined : { y: -4 }}
      whileTap={{ scale: 0.985 }}
      style={{ rotateX: tilt.rotateX, rotateY: tilt.rotateY, transformPerspective: tilt.perspective }}
      onClick={() => {
        // Now, as it is pressed (a click, a key or a tap): before the dialog locks the page.
        const opening = describe();
        if (opening) onOpen(opening.time, opening.source);
      }}
      onHoverStart={startPreview}
      onHoverEnd={stopPreview}
      onPointerMove={tilt.onPointerMove}
      onPointerLeave={tilt.onPointerLeave}
      onFocus={startFocusPreview}
      onBlur={stopFocusPreview}
    >
      {hero ? (
        <ProjectHero brand={hero} tileRef={tileRef} paused={holdDepth} />
      ) : thumbnail && !thumbnailFailed ? (
        <div className={`relative z-0 h-full w-full overflow-hidden ${THUMBNAIL_MOUNT_CLASS}`}>
          {/* Let the thumbnail's colours soften into the tile behind its crisp, uncropped copy. */}
          {/* Own compositing layer: WebKit otherwise re-renders the 40px blur in software on every
              repaint of the page, which cost ~100ms frames as a lift mounted /projects and as it settled. */}
          {/* Depth layers (useMediaDepth): the backdrop sits furthest back, the crisp copy moves at the full rate. */}
          <motion.div className="absolute inset-0" style={depth.back}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className={THUMBNAIL_BACKDROP_CLASS} src={thumbnail} alt="" aria-hidden="true" data-thumbnail-backdrop {...intrinsicSize(thumbnail)} {...lazy} />
          </motion.div>
          <div className={THUMBNAIL_VEIL_CLASS} />
          <motion.div className="absolute inset-0 z-10" style={depth.front}>
            {thumbLoop ? (
              // A designed thumbnail with footage: the poster and its loop share one
              // contained frame (a size container, so the loop's cqw radius matches
              // the poster's), and it carries the poster's dim and hover scale for both.
              <div
                data-thumb-frame
                className="absolute inset-0 m-auto opacity-95 transition duration-500 ease-out [container-type:inline-size] group-hover:scale-[1.015] group-hover:opacity-100 motion-reduce:transition-none"
                style={{
                  width: `min(100cqw, 100cqh * ${thumbLoop.aspect})`,
                  height: `min(100cqh, 100cqw / (${thumbLoop.aspect}))`,
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  ref={stillImage}
                  className="block h-full w-full"
                  src={thumbnail}
                  alt=""
                  {...intrinsicSize(thumbnail)}
                  {...lazy}
                  onError={() => setThumbnailFailed(true)}
                  style={THUMBNAIL_EDGE_STYLE}
                />
                <ThumbLoopVideo loop={thumbLoop} tileRef={tileRef} paused={holdDepth} />
              </div>
            ) : (
              <>
                {/* Sized and centred like object-contain, so the mask fades the drawn image's own edges. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  ref={stillImage}
                  className="absolute inset-0 m-auto h-auto max-h-full w-auto max-w-full opacity-95 transition duration-500 ease-out group-hover:scale-[1.015] group-hover:opacity-100 motion-reduce:transition-none"
                  src={thumbnail}
                  alt=""
                  {...intrinsicSize(thumbnail)}
                  {...lazy}
                  onError={() => setThumbnailFailed(true)}
                  style={THUMBNAIL_EDGE_STYLE}
                />
              </>
            )}
          </motion.div>
        </div>
      ) : hasDedicatedPreview ? (
        <motion.div className={`absolute inset-0 ${MEDIA_OVERSCAN}`} style={depth.front}>
          {/* No src until playPreview: preload is only a hint browsers may override.
              The poster is the clip's first frame (what the tile showed when the video
              preloaded), so the tile looks the same at rest, on phones and under reduced motion. */}
          <video
            ref={previewVideo}
            aria-hidden="true"
            poster={videoPoster}
            className="h-full w-full object-cover opacity-75 transition duration-500 ease-out group-hover:scale-[1.035] group-hover:opacity-100 motion-reduce:transition-none"
            preload="none"
            muted
            loop
            playsInline
          />
        </motion.div>
      ) : hasVideoThumbnail ? (
        <motion.div className={`absolute inset-0 ${MEDIA_OVERSCAN}`} style={depth.front}>
          {/* YouTube provides a project-specific still until a real walkthrough is available. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={stillImage}
            className="h-full w-full object-cover opacity-80 transition duration-500 ease-out group-hover:scale-[1.035] group-hover:opacity-100 motion-reduce:transition-none"
            src={youtubeStill}
            alt=""
            {...lazy}
            onError={() => setThumbnailFailed(true)}
          />
        </motion.div>
      ) : (
        <ProjectArchivePreview project={project} />
      )}
      {/* Soft light that follows the pointer (fine-pointer hover) or a phone's tilt, above the media and below the title. */}
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 z-[5] -ml-56 -mt-56 size-[28rem] rounded-full bg-[radial-gradient(circle,rgba(255,255,255,0.09),transparent_62%)]"
        style={{ x: tilt.sheenX, y: tilt.sheenY, opacity: tilt.sheenOpacity }}
      />
      {/* The poster's words as text: its pixels say them, but only this reaches screen readers (as the
          tile's description), search and find-in-page. Hidden from the name, which is "Open <name>". */}
      {posterText && showsThumbnail && (
        <span id={posterTextId} aria-hidden="true" className="sr-only">
          {posterText}
        </span>
      )}
      <div className="tile-shade pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-[#07090d] via-[#07090d]/80 to-transparent px-5 pb-5 pt-16 sm:px-6 sm:pb-6">
        {/* Tiles with room under the poster (see .tile-title-lift in globals.css): the title lifts and one compact row fades in under it. */}
        {/* A span, not a heading: a button may hold only phrasing content. Hidden from
            assistive tech because the button's aria-label already reads "Open <name>". */}
        {/* In the dialog title's own face (Space Boards, in capitals: its lowercase f, p
            and d read as "=" and hooks), so the name that flies into the title is the
            title from the start. The button's aria-label gives the name as written. */}
        <span aria-hidden="true" className={`tile-title-lift flex items-start gap-[0.3em] uppercase [font-size:calc(var(--text-lead)*0.9)] leading-[1.08] text-white ${spaceBoards.className}`}>
          {/* The project's own mark, centred on the name's first line and lifting with it. */}
          {logo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo} alt="" {...intrinsicSize(logo)} className="mt-[0.06em] h-[0.82em] w-auto max-w-[2.1em] shrink-0 object-contain" />
          )}
          <span className="min-w-0">
            {titleLines
              ? titleLines.map((line) => (
                  <span key={line} className="block whitespace-nowrap">
                    {line}
                  </span>
                ))
              : project.name}
          </span>
        </span>
        <div aria-hidden="true" className="tile-brief-meta absolute inset-x-5 bottom-5 hidden items-center gap-1.5 sm:inset-x-6 sm:bottom-6">
          {/* The whole stack, on one row, in the project's own order: whole chips that won't fit beside "Case notes" wrap out of sight. */}
          <span className="tile-brief-chips flex h-[calc(1.5rem+2px)] min-w-0 flex-wrap gap-1.5 overflow-hidden">
            {project.tech_stk.map((tech) => (
              <span key={tech} className="tile-brief-chip shrink-0 rounded-full border border-white/15 bg-black/30 px-2.5 py-1 text-[0.65rem] font-medium leading-4 text-white/75">
                {tech}
              </span>
            ))}
          </span>
          <span className="tile-brief-notes ml-auto inline-flex shrink-0 items-center gap-1.5 pl-2 text-xs font-semibold text-white">
            Case notes
            <ArrowRightIcon aria-hidden="true" size={14} className="transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </span>
        </div>
      </div>
    </motion.button>
  );
}

/** Names longer than this wrap to two lines on a short tile. */
const LONG_NAME_CHARS = 24;

/**
 * A designed thumbnail's footage, playing over the spot its poster shows on the
 * first frame, with whatever the poster paints above the footage laid back over
 * it. Plays only while a quarter of the tile is on screen and the dialog is
 * closed; never on phones or under reduced motion or Data Saver, where the
 * poster stands alone. Both layers stay hidden until the first frame plays and go again
 * (back to frame 0) when the dialog opens, so every hand-over is seamless.
 */
function ThumbLoopVideo({
  loop,
  tileRef,
  paused,
}: {
  loop: ThumbLoop;
  tileRef: RefObject<HTMLElement | null>;
  paused: boolean;
}) {
  const { video, overlay: top } = useLoopPlayback(tileRef, paused, true);

  const box = ([left, top, width, height]: ThumbLoop["rect"]) => ({
    left: `${left}%`,
    top: `${top}%`,
    width: `${width}%`,
    height: `${height}%`,
  });

  return (
    <>
      <video
        ref={video}
        aria-hidden="true"
        className="invisible absolute object-cover"
        style={{ ...box(loop.rect), borderRadius: loop.radius, WebkitMaskImage: loop.mask, maskImage: loop.mask }}
        preload="none"
        muted
        loop
        playsInline
        disablePictureInPicture
      >
        <source src={`${loop.src}.webm`} type="video/webm" />
        <source src={`${loop.src}.mp4`} type="video/mp4" />
      </video>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={top} aria-hidden="true" className="pointer-events-none invisible absolute" style={box(loop.topRect)} src={loop.top} alt="" {...intrinsicSize(loop.top)} />
    </>
  );
}

/**
 * Phones only: the projects past the first six, behind one button that says
 * how many there are, then as a compact list (thumbnail, name, two stack
 * chips) whose rows open the same dialog. Hidden with display, not removed, so
 * the cards stay in the page for search on every width; md and up show them
 * in the bento instead. Opening moves focus to the first row, since the
 * button it replaces goes.
 */
function EarlierProjects({
  projects,
  open,
  onOpenList,
  reduceMotion,
  onOpenProject,
}: {
  projects: Project[];
  open: boolean;
  onOpenList: () => void;
  reduceMotion: boolean;
  onOpenProject: (project: Project, source: ModalSource) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const focusFirst = useRef(false);
  const listId = useId();

  useEffect(() => {
    if (!open || !focusFirst.current) return;
    focusFirst.current = false;
    list.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [open]);

  if (projects.length === 0) return null;
  return (
    <div className="mt-6 md:hidden">
      {!open ? (
        <button
          type="button"
          aria-expanded={false}
          aria-controls={listId}
          onClick={() => {
            focusFirst.current = true;
            onOpenList();
          }}
          className="group flex w-full items-center justify-between rounded-full border border-white/10 bg-white/[0.03] py-2 pl-5 pr-2 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:scale-[0.98] motion-reduce:transition-none"
        >
          <span className="text-sm font-semibold text-white">
            {projects.length} earlier projects
          </span>
          <span aria-hidden="true" className="flex size-9 items-center justify-center rounded-full bg-white/10 text-white">
            <ArrowRightIcon size={16} className="rotate-90" />
          </span>
        </button>
      ) : (
        <>
          <h2 className={`px-1 font-mono text-[0.65rem] uppercase tracking-[0.22em] text-white/50`}>Earlier projects</h2>
          <ul
            ref={list}
            id={listId}
            className="mt-3 divide-y divide-white/[0.07] overflow-hidden rounded-[1.1rem] border border-white/10 bg-[#10141c] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
          >
            {projects.map((project, index) => {
              const thumbnail = "thumbnail" in project ? project.thumbnail : undefined;
              return (
                <motion.li
                  key={("id" in project && project.id) || project.name}
                  initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1], delay: reduceMotion ? 0 : index * 0.04 }}
                >
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={`Open ${project.name}`}
                    onClick={(event) => {
                      const row = event.currentTarget;
                      const media = row.querySelector("img");
                      // The thumbnail's rounded box is what the frame grows from and lands on.
                      const thumb = row.querySelector<HTMLElement>("[data-row-thumb]") ?? row;
                      onOpenProject(project, {
                        title: row.querySelector<HTMLElement>("[data-row-title]"),
                        tile: thumb,
                        media,
                        poster: thumbnail ?? null,
                        strength: 1,
                        onScreen: isOnScreen(row.getBoundingClientRect()),
                      });
                    }}
                    className="flex w-full items-center gap-4 px-4 py-3 text-left transition-colors duration-200 active:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                  >
                    <span data-row-thumb className="relative h-12 w-[85px] shrink-0 overflow-hidden rounded-lg bg-[#060606]">
                      {thumbnail && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={thumbnail} alt="" loading="lazy" {...intrinsicSize(thumbnail)} className="h-full w-full object-cover" />
                      )}
                    </span>
                    <span aria-hidden="true" className="min-w-0 flex-1">
                      <span data-row-title className={`line-clamp-2 text-[0.82rem] uppercase leading-[1.15] text-white ${spaceBoards.className}`}>{project.name}</span>
                      <span className="mt-1.5 flex gap-1.5 overflow-hidden">
                        {project.tech_stk.slice(0, 2).map((tech) => (
                          <span key={tech} className="shrink-0 rounded-full border border-white/15 px-2 py-0.5 text-[0.6rem] font-medium leading-4 text-white/70">
                            {tech}
                          </span>
                        ))}
                      </span>
                    </span>
                    <ArrowRightIcon aria-hidden="true" size={16} className="shrink-0 text-white/45" />
                  </button>
                </motion.li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

// Decorative stand-in for missing media; the tile's aria-label carries its name.
function ProjectArchivePreview({ project }: { project: Project }) {
  return (
    <div aria-hidden="true" className="relative flex h-full w-full overflow-hidden bg-[#0c1420] p-6 sm:p-8">
      <div className="absolute inset-0 opacity-50 [background-image:linear-gradient(rgb(var(--accent)/0.09)_1px,transparent_1px),linear-gradient(90deg,rgb(var(--accent)/0.09)_1px,transparent_1px)] [background-size:2rem_2rem]" />
      <div className="relative flex w-full flex-col justify-between border border-accent/20 p-4 sm:p-5">
        <span className="font-mono text-[0.65rem] uppercase tracking-[0.24em] text-accent">Project archive</span>
        <div>
          <span className="block text-4xl font-semibold tracking-[-0.08em] text-white/15">{project.name.slice(0, 2).toUpperCase()}</span>
          <span className="mt-3 block max-w-[18ch] text-sm font-medium leading-6 text-white/75">Interactive walkthrough coming soon.</span>
        </div>
      </div>
    </div>
  );
}
