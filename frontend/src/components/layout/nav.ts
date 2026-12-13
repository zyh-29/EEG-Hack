import { Box, Cctv, CreditCard, Gamepad2, House, Images, Package, Search, ShoppingBag, Sparkles, Tag, type LucideIcon } from "lucide-react";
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
const HOUSE_SIMULATOR: NavItem = { ...SIMULATOR, href: "/simulator/home" };
const SEARCH: NavItem = { href: "/search", label: "Search", icon: Search };
const MEMORIES: NavItem = { href: "/memories", label: "Memories", icon: Images };
const ITEMS: NavItem = { href: "/items", label: "My items", icon: Tag, feature: "my_items" };
const RESTOCK: NavItem = { href: "/restock", label: "Restock", icon: ShoppingBag };
const SUGGESTIONS: NavItem = { href: "/suggestions", label: "Suggestions", icon: Sparkles, feature: "suggestions" };

const ACCOUNT: NavItem[] = [{ href: "/plan", label: "Plan", icon: CreditCard }];

export interface Nav {
  /** The pages used every day: the phone's tab bar (at most 4, plus More), and first in the sidebar. */
  main: NavItem[];
  /** Behind "More" on phones. */
  library: NavItem[];
  account: NavItem[];
}

/**
 * Each account type's own menu. Which pages are off limits to the other type is
 * in lib/access.ts; keep the two in step.
 */
export function navFor(mode: AppMode, businessType: BusinessType | null): Nav {
  if (mode === "home") {
    return { main: [HOME, SPACE, CAMERAS, ITEMS], library: [RESTOCK, SEARCH, MEMORIES, HOUSE_SIMULATOR], account: ACCOUNT };
  }
  if (businessType === "warehouse") {
    return { main: [HOME, INVENTORY, SPACE, SIMULATOR], library: [CAMERAS, SEARCH, MEMORIES], account: ACCOUNT };
  }
  return { main: [HOME, SPACE, CAMERAS, INVENTORY], library: [SUGGESTIONS, SIMULATOR, SEARCH, MEMORIES], account: ACCOUNT };
}

/** Pages without their own entry light up the one they were opened from. */
const PARENTS: Record<string, string> = { "/station": "/cameras", "/camera": "/more", "/journey": "/", "/account": "/more", "/privacy": "/more" };

export function isActive(pathname: string, href: string): boolean {
  const at = PARENTS[pathname] ?? pathname;
  return href === "/" ? at === "/" : at === href || at.startsWith(`${href}/`);
}
