"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import { browser } from "react-dom";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowUp, ChevronLeft, CornerUpLeft, CornerUpRight, MapPin, Search, Undo2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { buildGrid, productIndex, type ProductInfo } from "./engine";
import { aisleCode, aisleName, aislePlace, deptName, LAYOUT_KEY, loadLayout, loadStock, STOCK_KEY, type StoreLayout } from "./layout";
import { drawFloor, drawRoute, drawYouAreHere, readTheme } from "./render";
import { searchProducts } from "./search";
import { directions, routeFrom, startPoint, type Directions, type Point, type StartPoint, type StepKind } from "./wayfinding";

const SUGGESTIONS = ["Milk", "Earbuds", "Batteries", "Coffee", "Towels", "Lego", "Ibuprofen", "Jeans"];
const IDLE_MS = 90_000;

function MiniMap({
  layout,
  stock,
  info,
  start,
  route,
}: {
  layout: StoreLayout;
  stock: Record<string, number> | null;
  info: ProductInfo | null;
  start: StartPoint | null;
  route: Point[] | null;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stockRef = useRef(stock);
  useEffect(() => {
    stockRef.current = stock;
  });

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!wrap || !canvas || !ctx) return;
    let raf = 0;
    const theme = readTheme(wrap);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth;
      const h = Math.round((w * layout.h) / layout.w);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.height = `${h}px`;
      }
      const cell = w / layout.w;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const s = stockRef.current;
      drawFloor(ctx, layout, {
        cell,
        theme,
        stock: s ? (id) => s[id] ?? 0 : undefined,
        showCameras: false,
        highlight: info ? { shelfId: info.shelf.id, section: info.section - 1 } : null,
        dimOthers: !!info,
      });
      if (route) drawRoute(ctx, route, cell, theme, now / 1000);
      if (start) drawYouAreHere(ctx, start.cell.x + 0.5, start.cell.y + 0.5, start.heading, cell, theme, now / 1000);
    };
    raf = requestAnimationFrame(frame);
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) raf = requestAnimationFrame(frame);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [layout, info, route, start]);

  return (
    <div ref={wrapRef} className="w-full overflow-hidden rounded-2xl">
      <canvas ref={canvasRef} className="block w-full" role="img" aria-label="Store map with the way to the item" />
    </div>
  );
}

const STEP_ICON: Record<StepKind, typeof ArrowUp> = {
  straight: ArrowUp,
  left: CornerUpLeft,
  right: CornerUpRight,
  back: Undo2,
  arrive: MapPin,
};

function Steps({ way }: { way: Directions }) {
  return (
    <ol className="mt-4 space-y-2">
      {way.steps.map((s, i) => {
        const Icon = STEP_ICON[s.kind];
        const arrive = s.kind === "arrive";
        return (
          <li key={i} className={cn("flex min-h-14 items-center gap-4 rounded-2xl px-4 py-2", arrive ? "bg-danger/10" : "bg-fill")}>
            <Icon className={cn("size-7 shrink-0", arrive ? "text-danger" : "text-accent")} strokeWidth={2.5} />
            <span className="min-w-0 flex-1 text-lg font-medium text-fg">{s.text}</span>
            {s.metres > 0 && <span className="shrink-0 text-base text-subtle tabular-nums">{s.metres} m</span>}
          </li>
        );
      })}
    </ol>
  );
}

function stockLabel(n: number) {
  if (n <= 0) return { text: "Out of stock", tone: "bg-danger/12 text-danger" };
  if (n <= 3) return { text: `Only ${n} left`, tone: "bg-warning/12 text-warning" };
  return { text: "In stock", tone: "bg-success/12 text-success" };
}

export function StoreKiosk() {
  use(browser("The kiosk reads the store layout saved in this browser."));

  const [layout, setLayout] = useState<StoreLayout>(() => loadLayout());
  const [stock, setStock] = useState<Record<string, number> | null>(() => loadStock());
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [touched, setTouched] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  // Which kiosk this tablet is: set once in its address, e.g. ?at=kiosk-electronics.
  const at = useSearchParams().get("at");
  const here = layout.kiosks.find((k) => k.id === at) ?? layout.kiosks[0] ?? null;

  // Live stock (and layout edits) from the simulator running in another tab.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STOCK_KEY) setStock(loadStock());
      if (e.key === LAYOUT_KEY || e.key === null) setLayout(loadLayout());
    };
    window.addEventListener("storage", onStorage);
    const t = setInterval(() => setStock(loadStock()), 4000);
    return () => {
      window.removeEventListener("storage", onStorage);
      clearInterval(t);
    };
  }, []);

  // Back to the start screen when nobody has touched it for a while.
  useEffect(() => {
    if (!query && !picked) return;
    const t = setTimeout(() => {
      setQuery("");
      setPicked(null);
    }, IDLE_MS);
    return () => clearTimeout(t);
  }, [query, picked, touched]);

  const grid = useMemo(() => buildGrid(layout), [layout]);
  const products = useMemo(() => productIndex(layout, grid), [layout, grid]);
  const start = useMemo(() => startPoint(layout, grid, here), [layout, grid, here]);
  const results = useMemo(
    () =>
      searchProducts(
        query,
        [...products.values()].map((p) => ({ product: p.product, aisleName: `${deptName(layout, p.aisle)} ${aisleName(layout, p.aisle)}` })),
        6,
      ),
    [query, products, layout],
  );
  const chosen = (picked && results.some((r) => r.product.id === picked) ? picked : results[0]?.product.id) ?? null;
  const info = chosen ? (products.get(chosen) ?? null) : null;
  const route = useMemo(() => (info ? routeFrom(grid, start, info) : null), [grid, start, info]);
  const way = useMemo(() => (info && start && route ? directions(layout, start, route, info) : null), [layout, start, route, info]);
  const left = (id: string, fallback: number) => stock?.[id] ?? fallback;

  const search = (q: string) => {
    setQuery(q);
    setPicked(null);
    setTouched((n) => n + 1);
  };

  return (
    <div
      className="fixed inset-0 z-[60] overflow-y-auto bg-bg"
      onPointerDown={() => setTouched((n) => n + 1)}
    >
      <div className="mx-auto flex min-h-full max-w-6xl flex-col px-4 pt-[max(env(safe-area-inset-top),1.25rem)] pb-[max(env(safe-area-inset-bottom),1.5rem)] sm:px-10">
        <div className="flex items-center justify-between">
          <Link href="/simulator/store" className="inline-flex min-h-10 items-center text-sm text-subtle">
            <ChevronLeft className="size-4" /> Staff
          </Link>
          <p className="hidden text-sm font-medium text-subtle sm:block">{layout.name} · Store guide</p>
          {here && (
            <label className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-surface px-4 text-sm text-subtle shadow-card">
              <MapPin className="size-4 shrink-0 text-success" />
              <span className="sr-only">This kiosk’s location</span>
              <select
                value={here.id}
                onChange={(e) => window.history.replaceState(null, "", `?at=${encodeURIComponent(e.target.value)}`)}
                className="min-h-10 bg-transparent font-medium text-fg outline-none"
              >
                {layout.kiosks.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {/* Once there are results, the room goes to the map and the steps. */}
        <h1 className={cn("text-center font-bold tracking-tight text-fg", query.trim() ? "sr-only" : "mt-4 text-[1.75rem] leading-tight sm:mt-6 sm:text-5xl")}>
          What are you looking for?
        </h1>
        <form
          className="mx-auto mt-4 w-full max-w-3xl sm:mt-6"
          onSubmit={(e) => {
            e.preventDefault();
            inputRef.current?.blur();
          }}
        >
          <label className="flex min-h-14 items-center gap-3 rounded-3xl bg-surface px-4 sm:min-h-18 sm:px-6 shadow-card ring-2 ring-transparent focus-within:ring-accent">
            <Search className="size-6 shrink-0 text-subtle sm:size-7" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder="Try “milk”, “batteries” or “coffee”"
              className="min-h-14 w-full min-w-0 bg-transparent sm:min-h-18 text-2xl text-fg outline-none placeholder:text-subtle"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
              aria-label="Search the store"
            />
            {query && (
              <button
                type="button"
                onClick={() => search("")}
                aria-label="Clear"
                className="pressable flex size-10 shrink-0 items-center justify-center rounded-full bg-fill sm:size-12 text-muted"
              >
                <X className="size-6" />
              </button>
            )}
          </label>
        </form>

        {!query.trim() ? (
          <>
            <div className="mx-auto mt-6 flex max-w-3xl flex-wrap justify-center gap-2 sm:gap-3">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => search(s)}
                  className="pressable min-h-11 rounded-full bg-surface px-4 text-base sm:min-h-14 sm:px-6 sm:text-lg font-medium text-fg shadow-card"
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="mx-auto mt-8 w-full max-w-3xl rounded-3xl bg-surface p-2 shadow-card sm:p-4">
              <MiniMap layout={layout} stock={stock} info={null} start={start} route={null} />
              <p className="mt-3 flex items-center justify-center gap-2 text-base text-subtle">
                <span className="size-3 rounded-full bg-success" /> You are here, at the {here ? `${here.name} kiosk` : "entrance"}
              </p>
            </div>
          </>
        ) : results.length === 0 ? (
          <div className="mx-auto mt-12 max-w-xl text-center">
            <p className="text-2xl font-semibold text-fg">We couldn’t find “{query.trim()}”.</p>
            <p className="mt-2 text-lg text-subtle">Check the spelling, or ask a team member at the tills.</p>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 sm:mt-6 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
            <ul className="space-y-3">
              {results.map(({ product }) => {
                const p = products.get(product.id);
                const n = left(product.id, product.stock);
                const st = stockLabel(n);
                const on = chosen === product.id;
                return (
                  <li key={product.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setPicked(product.id);
                        mapRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); // above the list on phones
                        setTouched((x) => x + 1);
                      }}
                      className={cn(
                        "pressable flex min-h-24 w-full items-center gap-x-4 gap-y-2 rounded-3xl bg-surface p-4 text-left max-sm:flex-wrap sm:p-5 shadow-card ring-2",
                        on ? "ring-accent" : "ring-transparent",
                      )}
                    >
                      <span className="flex size-14 shrink-0 flex-col items-center justify-center rounded-2xl bg-accent text-white">
                        <span className="text-[11px] leading-none font-semibold uppercase opacity-80">Aisle</span>
                        <span className="text-2xl leading-tight font-bold">{p ? aisleCode(layout, p.aisle) : "?"}</span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-lg leading-snug font-semibold sm:truncate sm:text-xl text-fg">{product.name}</span>
                        <span className="mt-0.5 block text-sm text-subtle sm:truncate sm:text-base">
                          {p ? `${aislePlace(layout, p.aisle)} · ${aisleName(layout, p.aisle)} · shelf ${p.shelf.label}` : "Ask a team member"}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-3 max-sm:w-full max-sm:pl-18 sm:flex-col sm:items-end sm:gap-1.5">
                        <span className={cn("rounded-full px-3 py-1 text-sm font-semibold", st.tone)}>{st.text}</span>
                        {product.price > 0 && <span className="text-base text-subtle tabular-nums">${product.price.toFixed(2)}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {info && (
              <div ref={mapRef} className="scroll-mt-4 rounded-3xl bg-surface p-3 shadow-card max-lg:order-first sm:p-4 lg:sticky lg:top-6 lg:self-start">
                <MiniMap layout={layout} stock={stock} info={info} start={start} route={route} />
                <div className="mt-4 flex items-start gap-3 px-1">
                  <MapPin className="mt-1 size-6 shrink-0 text-danger" />
                  <div>
                    <p className="text-xl font-semibold text-fg">
                      {info.product.name}: {aislePlace(layout, info.aisle)}
                    </p>
                    <p className="mt-1 text-base text-subtle">
                      {way
                        ? way.metres < 3
                          ? "It’s right next to this kiosk."
                          : `${way.metres} m from here, about ${way.minutes} min on foot. Follow the blue line.`
                        : "We can’t find a way to this shelf from here. Please ask a team member."}
                    </p>
                    {left(info.product.id, info.product.stock) <= 0 && (
                      <p className="mt-2 text-base font-medium text-danger">Out of stock right now. A team member can check the back room.</p>
                    )}
                  </div>
                </div>
                {way && <Steps way={way} />}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
