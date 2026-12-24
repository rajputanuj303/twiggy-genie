import type { Diet, OrderItemSnapshot } from "@twiggy/shared";

export interface WebUserProfile {
  id: string;
  email: string;
  name: string;
  address: string | null;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  defaultBudgetInr: number | null;
}

export interface WebCartItem {
  id: string;
  dishId: string;
  name: string;
  quantity: number;
  unitPriceInr: number;
  lineTotalInr: number;
  allergens?: string[];
  isVeg?: boolean;
  isJain?: boolean;
  isEgg?: boolean;
  prepTimeMins?: number;
}

export interface WebCartState {
  cart: { id: string; restaurantId: string; updatedAt?: string } | null;
  restaurant: {
    id: string;
    name: string;
    city: string;
    isOpen: boolean;
    rating: number;
    description: string;
    etaMins?: number;
  } | null;
  items: WebCartItem[];
  subtotalInr: number;
  itemCount: number;
}

export interface WebPreviewState {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  subtotal_inr: number;
  taxes_inr: number;
  delivery_fee_inr: number;
  total_inr: number;
  eta_mins: number;
  requires_high_value_ack: boolean;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
}

export interface WebOrderSummary {
  id: string;
  restaurantId: string;
  status:
    | "PLACED"
    | "ACCEPTED"
    | "PREPARING"
    | "OUT_FOR_DELIVERY"
    | "DELIVERED"
    | "CANCELLED";
  totalInr: number;
  etaMins: number;
  itemsJson?: OrderItemSnapshot[];
  createdAt: string;
  updatedAt: string;
}

export interface PreferenceSuggestion {
  restaurantId: string;
  restaurantName?: string;
  dishName: string;
  dishId: string;
  orderCount: number;
  promptText: string;
}

/**
 * G2: Computes a lightweight preference memory suggestion ("your usual from X?")
 * from the signed-in user's past orders.
 */
export function deriveUsualSuggestion(
  orders: readonly WebOrderSummary[],
  restaurantNames?: ReadonlyMap<string, string>
): PreferenceSuggestion | null {
  if (orders.length === 0) return null;
  const counts = new Map<
    string,
    { restaurantId: string; dishId: string; dishName: string; count: number }
  >();

  for (const order of orders) {
    if (order.status === "CANCELLED") continue;
    for (const item of order.itemsJson ?? []) {
      const key = `${order.restaurantId}:${item.dishId}`;
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, {
          restaurantId: order.restaurantId,
          dishId: item.dishId,
          dishName: item.name,
          count: 1,
        });
      }
    }
  }

  let best: {
    restaurantId: string;
    dishId: string;
    dishName: string;
    count: number;
  } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  }
  if (!best) return null;

  const restName = restaurantNames?.get(best.restaurantId);
  return {
    restaurantId: best.restaurantId,
    restaurantName: restName,
    dishId: best.dishId,
    dishName: best.dishName,
    orderCount: best.count,
    promptText: restName
      ? `Order my usual ${best.dishName} from ${restName}`
      : `Order my usual ${best.dishName} from ${best.restaurantId}`,
  };
}

export function getApiBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"
  ).replace(/\/+$/, "");
}
