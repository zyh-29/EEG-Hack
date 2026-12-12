"use client";

import { useState, type FormEvent } from "react";
import { ArrowRight, Search } from "lucide-react";
import { cn } from "@/lib/cn";
import { Spinner } from "@/components/ui/spinner";

export function SearchBar({
  onSearch,
  initialQuery = "",
  loading = false,
  size = "md",
  autoFocus = false,
}: {
  onSearch: (query: string) => void;
  initialQuery?: string;
  loading?: boolean;
  size?: "md" | "lg";
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState(initialQuery);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (q) onSearch(q);
  };

  return (
    <form onSubmit={submit} role="search" className="relative">
      <Search
        className={cn(
          "pointer-events-none absolute top-1/2 -translate-y-1/2 text-subtle",
          size === "lg" ? "left-4 size-5" : "left-3.5 size-4",
        )}
      />
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Where did I leave my wallet?"
        aria-label="Ask about your surroundings"
        autoFocus={autoFocus}
        maxLength={500}
        className={cn(
          "w-full rounded-xl border border-border bg-surface text-fg placeholder:text-subtle",
          "transition-colors focus:border-border-strong focus:outline-none",
          size === "lg" ? "h-14 pr-14 pl-12 text-base" : "h-11 pr-12 pl-10 text-sm",
        )}
      />
      <button
        type="submit"
        disabled={!query.trim() || loading}
        aria-label="Search"
        className={cn(
          "absolute top-1/2 right-2 flex -translate-y-1/2 items-center justify-center rounded-lg bg-fg text-bg transition-opacity",
          "disabled:opacity-25",
          size === "lg" ? "size-10" : "size-8",
        )}
      >
        {loading ? <Spinner className="size-4 text-bg" /> : <ArrowRight className="size-4" />}
      </button>
    </form>
  );
}
