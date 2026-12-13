import type { ReactNode } from "react";
import { ArrowUp, Check, ExternalLink, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatRelative } from "@/lib/format";
import type { BuyLink, Restock, Suggestion, SuggestionListKind, SuggestionRelation, SuggestionWindow } from "@/types";

const LIST_LABEL: Record<SuggestionListKind, string> = {
  best_sellers: "Best Sellers",
  movers: "Movers & Shakers",
  new_releases: "Hot New Releases",
  trending: "Trending",
};

const RELATION: Record<SuggestionRelation, string> = {
  complement: "Pairs with your stock",
  substitute: "Similar to what you sell",
  unrelated: "New for you",
};

function money(value: number | null, currency: string | null): string | null {
  if (value == null) return null;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD" }).format(value);
  } catch {
    return `$${value.toFixed(2)}`;
  }
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Products running low, emptiest first, with where to buy more once that's known. */
export function RestockList({ items }: { items: Restock[] }) {
  return (
    <Card>
      <ul className="divide-y divide-border">
        {items.map((item) => {
          const left = 1 - item.sold_share;
          const facts = [
            item.reason.replace(/\.$/, ""),
            item.shop_price != null && `you sell at ${money(item.shop_price, item.buy?.currency ?? null)}`,
            item.margin != null && `about ${percent(item.margin)} margin at wholesale`,
          ];
          return (
            <Row
              key={item.name}
              title={item.name}
              badge={
                item.trending && (
                  <Badge tone="accent">
                    <TrendingUp className="size-3" /> {item.trending}
                  </Badge>
                )
              }
              facts={facts}
              links={<BuyLinks buy={item.buy} wholesale={item.wholesale} />}
            >
              <div className="mt-2.5 h-1 max-w-64 overflow-hidden rounded-full bg-fill">
                <div
                  className={cn("h-full rounded-full", left <= 0.2 ? "bg-danger" : "bg-warning")}
                  style={{ width: `${Math.max(3, left * 100)}%` }}
                />
              </div>
            </Row>
          );
        })}
      </ul>
    </Card>
  );
}

/** New products worth stocking, best match first. */
export function TrendingList({ items, window }: { items: Suggestion[]; window: SuggestionWindow }) {
  return (
    <Card>
      <ol className="divide-y divide-border">
        {items.map((s, i) => {
          const climb = Math.max(0, ...s.evidence.map((e) => e.rank_change ?? 0));
          return (
            <Row
              key={s.key}
              rank={i + 1}
              title={s.name}
              price={money(s.price, s.currency)}
              badge={
                climb > 0 && (
                  <Badge tone="accent">
                    <ArrowUp className="size-3" /> {climb} this {window}
                  </Badge>
                )
              }
              facts={[s.brand, RELATION[s.relation], s.margin != null && `about ${percent(s.margin)} margin`]}
              links={<BuyLinks buy={s.buy} wholesale={s.wholesale} />}
            >
              <p className="mt-2 text-sm text-muted">{s.fit_reason || s.trend_reason}</p>
              <Why suggestion={s} />
            </Row>
          );
        })}
      </ol>
    </Card>
  );
}

function Row({
  rank,
  title,
  price,
  badge,
  facts,
  links,
  children,
}: {
  rank?: number;
  title: string;
  price?: string | null;
  badge?: ReactNode;
  facts: (string | null | false | undefined)[];
  links: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-4 px-5 py-4">
      {rank != null && <span className="w-5 shrink-0 pt-0.5 text-sm font-medium text-subtle tabular-nums">{rank}</span>}
      <div className="flex min-w-0 flex-1 flex-col gap-x-6 gap-y-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 className="line-clamp-2 text-[15px] font-semibold text-fg" title={title}>
              {title}
            </h3>
            {badge}
          </div>
          <p className="mt-1 text-xs text-subtle">
            {price && <span className="font-medium text-fg">{price}</span>}
            {price && " · "}
            {facts.filter(Boolean).join(" · ")}
          </p>
          {children}
        </div>
        {links}
      </div>
    </li>
  );
}

/** Why it was picked: the trend, the scores and the store pages behind them. */
function Why({ suggestion: s }: { suggestion: Suggestion }) {
  return (
    <details className="mt-1 text-xs text-subtle">
      <summary className="inline-flex min-h-9 cursor-pointer list-none items-center font-medium text-accent select-none [&::-webkit-details-marker]:hidden">
        Why this one
      </summary>
      <div className="space-y-3 pt-1 pb-1">
        {s.fit_reason && s.trend_reason && <p>{s.trend_reason}</p>}
        <dl className="grid max-w-md grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
          {(["trend", "fit", "margin", "demand"] as const).map((k) => (
            <div key={k}>
              <dt className="capitalize">{k}</dt>
              <dd className="font-medium text-fg tabular-nums">{percent(s.scores[k] ?? 0)}</dd>
            </div>
          ))}
        </dl>
        <ul className="space-y-1">
          {s.evidence.map((e, i) => {
            const text = [
              [e.source, e.list_kind && LIST_LABEL[e.list_kind]].filter(Boolean).join(" "),
              e.rank != null && `#${e.rank}${e.rank_category ? ` in ${e.rank_category}` : ""}`,
              money(e.price, s.currency),
              `checked ${formatRelative(e.fetched_at)}`,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={i}>
                {e.url ? (
                  <a href={e.url} target="_blank" rel="noopener noreferrer" className="hover:text-fg hover:underline">
                    {text} <ExternalLink className="inline size-3" />
                  </a>
                ) : (
                  text
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </details>
  );
}

function BuyLinks({ buy, wholesale }: { buy: BuyLink | null; wholesale: BuyLink | null }) {
  if (!buy && !wholesale) return null;
  return (
    <div className="flex shrink-0 flex-wrap gap-2 md:w-60 md:flex-col">
      {buy && <BuyButton link={buy} label="Buy" primary />}
      {wholesale && <BuyButton link={wholesale} label="Wholesale" />}
    </div>
  );
}

function BuyButton({ link, label, primary = false }: { link: BuyLink; label: string; primary?: boolean }) {
  const found = link.kind === "product";
  const detail = found
    ? [link.source, link.in_stock === false ? "out of stock" : money(link.price, link.currency)].filter(Boolean).join(" · ")
    : `search ${link.source}`;
  const title = !found
    ? "No exact page found. Opens the store's search."
    : link.verified && link.checked_at
      ? `Page checked ${formatRelative(link.checked_at)}`
      : "Opens the store's page";
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      className={cn(
        "pressable inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full px-4 text-xs font-medium",
        primary ? "bg-accent-fill text-white" : "bg-fill text-fg",
      )}
    >
      {label}
      <span className={cn("min-w-0 flex-1 truncate font-normal", primary ? "text-white/85" : "text-subtle")}>{detail}</span>
      {found && link.verified && <Check className="size-3.5 shrink-0" aria-label="Page checked" />}
    </a>
  );
}
