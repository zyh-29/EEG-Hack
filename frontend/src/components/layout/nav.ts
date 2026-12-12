import { Box, Cctv, CreditCard, House, Images, Package, Search, Tag, type LucideIcon } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** The plan feature the page needs (shows a lock when the plan lacks it). */
  feature?: string;
}

/** The pages used every day: the phone's tab bar, and first in the sidebar. */
export const MAIN: NavItem[] = [
  { href: "/", label: "Home", icon: House },
  { href: "/space", label: "3D space", icon: Box },
  { href: "/cameras", label: "Cameras", icon: Cctv },
  { href: "/inventory", label: "Inventory", icon: Package },
];

/** Behind "More" on phones. */
export const LIBRARY: NavItem[] = [
  { href: "/search", label: "Search", icon: Search },
  { href: "/memories", label: "Memories", icon: Images },
  { href: "/items", label: "My items", icon: Tag, feature: "my_items" },
];

export const ACCOUNT: NavItem[] = [{ href: "/plan", label: "Plan", icon: CreditCard }];

/** Pages without their own entry light up the one they were opened from. */
const PARENTS: Record<string, string> = { "/station": "/cameras", "/camera": "/cameras", "/journey": "/", "/account": "/more", "/privacy": "/more" };

export function isActive(pathname: string, href: string): boolean {
  const at = PARENTS[pathname] ?? pathname;
  return href === "/" ? at === "/" : at === href || at.startsWith(`${href}/`);
}
