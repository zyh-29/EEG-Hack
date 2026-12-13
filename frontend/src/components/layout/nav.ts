import { Box, Cctv, CreditCard, Gamepad2, House, Images, Package, Search, Sparkles, Tag, type LucideIcon } from "lucide-react";
import type { AppMode, BusinessType } from "@/lib/profile";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** The plan feature the page needs (shows a lock when the plan lacks it). */
  feature?: string;
}

const HOME: NavItem = { href: "/", label: "Home", icon: House };
const SPACE: NavItem = { href: "/space", label: "3D space", icon: Box };
const CAMERAS: NavItem = { href: "/cameras", label: "Cameras", icon: Cctv };
const INVENTORY: NavItem = { href: "/inventory", label: "Inventory", icon: Package };
const SIMULATOR: NavItem = { href: "/simulator", label: "Simulator", icon: Gamepad2 };
const SEARCH: NavItem = { href: "/search", label: "Search", icon: Search };
const MEMORIES: NavItem = { href: "/memories", label: "Memories", icon: Images };
const ITEMS: NavItem = { href: "/items", label: "My items", icon: Tag, feature: "my_items" };
const SUGGESTIONS: NavItem = { href: "/suggestions", label: "Suggestions", icon: Sparkles, feature: "suggestions" };

/** The pages used every day: the phone's tab bar (at most 4, plus More), and first in the sidebar. */
export const MAIN: NavItem[] = [HOME, SPACE, CAMERAS, INVENTORY];

/** Behind "More" on phones. */
export const LIBRARY: NavItem[] = [SEARCH, MEMORIES, ITEMS, SIMULATOR];

export const ACCOUNT: NavItem[] = [{ href: "/plan", label: "Plan", icon: CreditCard }];

export interface Nav {
  main: NavItem[];
  library: NavItem[];
  account: NavItem[];
}

/** Home keeps the tabs above; a store gets suggestions and the simulator in reach, a warehouse leads with inventory. */
export function navFor(mode: AppMode, businessType: BusinessType | null): Nav {
  if (mode === "home") return { main: MAIN, library: LIBRARY, account: ACCOUNT };
  if (businessType === "warehouse") {
    return { main: [HOME, INVENTORY, SPACE, SIMULATOR], library: [CAMERAS, SEARCH, MEMORIES], account: ACCOUNT };
  }
  return { main: [HOME, SPACE, CAMERAS, INVENTORY], library: [SUGGESTIONS, SIMULATOR, SEARCH, MEMORIES], account: ACCOUNT };
}

/** Pages without their own entry light up the one they were opened from. */
const PARENTS: Record<string, string> = { "/station": "/cameras", "/camera": "/cameras", "/journey": "/", "/account": "/more", "/privacy": "/more" };

export function isActive(pathname: string, href: string): boolean {
  const at = PARENTS[pathname] ?? pathname;
  return href === "/" ? at === "/" : at === href || at.startsWith(`${href}/`);
}
