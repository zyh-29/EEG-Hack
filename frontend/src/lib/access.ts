import type { AppMode } from "./profile";

/**
 * Which account type each page belongs to. Pages not listed (search, cameras,
 * memories, 3D space, ...) are for everyone. This keeps each account's app to
 * its own features; it is not a security check, since people pick their own type.
 */
const PAGES: { path: string; title: string; mode: AppMode }[] = [
  { path: "/items", title: "My items", mode: "home" },
  { path: "/restock", title: "Restock", mode: "home" },
  { path: "/simulator/home", title: "The house simulator", mode: "home" },
  { path: "/inventory", title: "Inventory", mode: "business" },
  { path: "/theft", title: "Theft check", mode: "business" },
  { path: "/suggestions", title: "Suggestions", mode: "business" },
  { path: "/simulator/store", title: "The store simulator", mode: "business" },
  { path: "/simulator/warehouse", title: "The warehouse simulator", mode: "business" },
];

/** Shoppers use the kiosk on a tablet that nobody set up with an account type. */
const OPEN = ["/simulator/store/kiosk"];

const within = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);

/** The entry for a page that only one account type has, or null when everyone has it. */
export function restrictionFor(pathname: string) {
  if (OPEN.some((p) => within(pathname, p))) return null;
  return PAGES.find((p) => within(pathname, p.path)) ?? null;
}
