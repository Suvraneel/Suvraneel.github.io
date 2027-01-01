import { usePathname } from "next/navigation";
import { pagePathOf } from "@lib/pageTransition";

/**
 * usePathname, with a project's own page (/projects/sheetah) read as the
 * Projects page it opens over (see pagePathOf).
 */
export const usePagePath = () => pagePathOf(usePathname());
