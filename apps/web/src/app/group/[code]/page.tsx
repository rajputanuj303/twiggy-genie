"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { getApiBaseUrl } from "@/lib/preferences";

interface GroupView {
  status: "OPEN" | "LOCKED" | "ORDERED";
  expiresAt: string;
  restaurant: { id: string; name: string; city: string; isOpen: boolean };
  items: Array<{
    id: string;
    memberLabel: string;
    dishId: string;
    dishName: string;
    quantity: number;
    unitPriceInr: number;
  }>;
  subtotalInr: number;
}

interface MenuDish {
  id: string;
  name: string;
  priceInr: number;
  available: boolean;
  blockedReason: string | null;
}

const STORAGE_TOKEN_KEY = "twiggy_genie_token";

export default function GroupOrderPage() {
  const { code } = useParams<{ code: string }>();
  const [group, setGroup] = useState<GroupView | null>(null);
  const [menu, setMenu] = useState<MenuDish[]>([]);
  const [token, setToken] = useState("");
  const [memberLabel, setMemberLabel] = useState("");
  const [dishId, setDishId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const apiUrl = getApiBaseUrl();

  const loadGroup = useCallback(async () => {
    const response = await fetch(
      `${apiUrl}/api/group-orders/${encodeURIComponent(code)}`
    );
    const data = (await response.json()) as GroupView & { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Unable to load group order");
    setGroup(data);
    const menuResponse = await fetch(
      `${apiUrl}/api/restaurants/${encodeURIComponent(data.restaurant.id)}/menu`
    );
    const menuData = (await menuResponse.json()) as { dishes?: MenuDish[] };
    if (!menuResponse.ok) throw new Error("Unable to load the restaurant menu");
    setMenu((menuData.dishes ?? []).filter((dish) => dish.available));
  }, [apiUrl, code]);

  useEffect(() => {
    setToken(localStorage.getItem(STORAGE_TOKEN_KEY) ?? "");
    loadGroup().catch((error: unknown) => {
      setNotice(error instanceof Error ? error.message : "Unable to load group order");
    });
  }, [loadGroup]);

  async function addItem(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!memberLabel.trim() || !dishId || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `${apiUrl}/api/group-orders/${encodeURIComponent(code)}/items`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            memberLabel,
            dishId,
            quantity,
            diet,
            allergens: allergens
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean),
          }),
        }
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Unable to add item");
      setNotice("Item added. It passed the host and member safety checks.");
      await loadGroup();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to add item");
    } finally {
      setBusy(false);
    }
  }

  async function mergeToCart() {
    if (!token || busy) {
      setNotice("Sign in as the group host in the main app to merge this order.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `${apiUrl}/api/group-orders/${encodeURIComponent(code)}/merge-to-cart`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = (await response.json()) as {
        error?: string;
        next?: string;
      };
      if (!response.ok) throw new Error(data.error ?? "Unable to merge group order");
      setNotice(
        `${data.next ?? "Group items merged."} Return to Twiggy Genie to preview and confirm.`
      );
      await loadGroup();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to merge group order");
    } finally {
      setBusy(false);
    }
  }

  const availableMenu = menu.filter((dish) => !dish.blockedReason);

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100">
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-400">
            Twiggy Genie · Group order
          </p>
          <h1 className="mt-2 text-2xl font-bold">
            {group?.restaurant.name ?? "Loading shared order"}
          </h1>
          {group && (
            <p className="mt-1 text-sm text-slate-400">
              {group.restaurant.city} · {group.status} · link expires{" "}
              {new Date(group.expiresAt).toLocaleString("en-IN")}
            </p>
          )}
        </header>

        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <h2 className="font-semibold">Add your item</h2>
          <p className="mt-1 text-sm text-slate-400">
            Every item is checked against the host and your diet/allergen filters.
          </p>
          <form onSubmit={addItem} className="mt-4 grid gap-3 sm:grid-cols-2">
            <input
              required
              maxLength={60}
              value={memberLabel}
              onChange={(event) => setMemberLabel(event.target.value)}
              placeholder="Your name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            <select
              required
              value={dishId}
              onChange={(event) => setDishId(event.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="">Choose a dish</option>
              {availableMenu.map((dish) => (
                <option key={dish.id} value={dish.id}>
                  {dish.name} · ₹{dish.priceInr}
                </option>
              ))}
            </select>
            <select
              value={diet}
              onChange={(event) => setDiet(event.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="veg">Vegetarian</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="nonveg">Non-vegetarian</option>
            </select>
            <input
              value={allergens}
              onChange={(event) => setAllergens(event.target.value)}
              placeholder="Allergens to avoid (comma separated)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="number"
              min={1}
              max={50}
              value={quantity}
              onChange={(event) => setQuantity(Number(event.target.value))}
              aria-label="Quantity"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={busy || group?.status !== "OPEN"}
              className="rounded-lg bg-emerald-400 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50"
            >
              Add to group
            </button>
          </form>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Group items</h2>
            <span className="text-sm text-slate-300">
              Subtotal ₹{group?.subtotalInr ?? 0}
            </span>
          </div>
          <ul className="mt-4 divide-y divide-slate-800">
            {(group?.items ?? []).map((item) => (
              <li key={item.id} className="flex justify-between py-3 text-sm">
                <span>
                  <span className="text-slate-400">{item.memberLabel}: </span>
                  {item.quantity}× {item.dishName}
                </span>
                <span>₹{item.quantity * item.unitPriceInr}</span>
              </li>
            ))}
            {group?.items.length === 0 && (
              <li className="py-3 text-sm text-slate-500">No items yet.</li>
            )}
          </ul>
          <button
            type="button"
            onClick={mergeToCart}
            disabled={busy || !group?.items.length || group.status !== "OPEN"}
            className="mt-4 w-full rounded-lg border border-emerald-500/50 px-4 py-2 text-sm text-emerald-300 disabled:opacity-40"
          >
            Merge to host cart
          </button>
        </section>
        {notice && (
          <p role="status" className="rounded-lg border border-slate-800 bg-slate-900 p-3 text-sm text-slate-300">
            {notice}
          </p>
        )}
      </div>
    </main>
  );
}
