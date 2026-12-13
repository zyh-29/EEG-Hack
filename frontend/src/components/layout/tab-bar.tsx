"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Ellipsis } from "lucide-react";
import { cn } from "@/lib/cn";
import { useAppMode } from "@/hooks/use-app-mode";
import { isActive, navFor, type NavItem } from "./nav";

const MORE: NavItem = { href: "/more", label: "More", icon: Ellipsis };

/** Phone navigation: always in reach of the thumb. */
export function TabBar() {
  const pathname = usePathname();
  const { mode, businessType } = useAppMode();
  const nav = navFor(mode, businessType);
  const inMore = isActive(pathname, "/more") || [...nav.library, ...nav.account].some((n) => n.href !== "/search" && isActive(pathname, n.href));
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-bar pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] backdrop-blur-xl backdrop-saturate-150 md:hidden"
    >
      <ul className="mx-auto grid h-13 max-w-lg grid-cols-5">
        {[...nav.main, MORE].map((item) => {
          const { href, label, icon: Icon } = item;
          const active = item === MORE ? inMore : isActive(pathname, href) || (href === "/" && pathname === "/search");
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-full flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors",
                  active ? "text-accent" : "text-subtle",
                )}
              >
                <Icon className="size-6" strokeWidth={active ? 2.1 : 1.7} />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
