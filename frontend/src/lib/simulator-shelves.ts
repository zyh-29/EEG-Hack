import { deptName, loadLayout, loadStock } from "@/components/simulator/store/layout";
import type { SuggestionRequest } from "@/types";

/** The store simulator's shelves as Suggestions input: every product with its
 *  department, price, and live stock (so fast sellers stand out). Browser only. */
export function simulatorShelves(): SuggestionRequest {
  const layout = loadLayout();
  const stock = loadStock() ?? {};
  const products = layout.shelves.flatMap((shelf) =>
    shelf.products.map((p) => ({
      name: p.name,
      category: deptName(layout, shelf.aisle) || shelf.label || null,
      price: p.price,
      stock: typeof stock[p.id] === "number" ? stock[p.id] : p.stock,
      max: p.max,
    })),
  );
  return { source: "simulator", store_name: layout.name || "Store simulator", products: products.slice(0, 500) };
}
