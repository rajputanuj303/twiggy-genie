"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { DIETS, KNOWN_ALLERGENS, type Diet } from "@twiggy/shared";
import { getApiBaseUrl, type WebUserProfile } from "@/lib/preferences";

interface ProfileDrawerProps {
  open: boolean;
  onClose: () => void;
  token: string;
  user: WebUserProfile;
  onUpdated: (user: WebUserProfile) => void;
}

const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
];

export function ProfileDrawer({
  open,
  onClose,
  token,
  user,
  onUpdated,
}: ProfileDrawerProps) {
  const [name, setName] = useState(user.name);
  const [address, setAddress] = useState(user.address ?? "");
  const [city, setCity] = useState(user.city);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(
    user.defaultBudgetInr ? String(user.defaultBudgetInr) : ""
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  if (!open) return null;

  function toggleAllergen(a: string) {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/auth/profile`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          address: address || null,
          city,
          diet,
          allergens,
          default_budget_inr: budget ? Number(budget) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to update profile");
      onUpdated(data.user);
      setStatus("Saved!");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Error saving profile");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/60 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-sm flex-col border-l border-slate-800 bg-slate-900 p-5">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h2 className="text-lg font-semibold text-white">Profile & Guardrails</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="mt-4 flex flex-1 flex-col gap-4 overflow-y-auto">
          <div>
            <label className="text-xs font-medium text-slate-400">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400">Address</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-slate-400">City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-slate-400">Diet</label>
              <select
                value={diet}
                onChange={(e) => setDiet(e.target.value as Diet)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                {DIETS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400">
              Default budget (₹)
            </label>
            <input
              type="number"
              min={50}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="e.g. 500"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-400">
              Allergens (hard-blocked by code guardrails)
            </label>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {KNOWN_ALLERGENS.map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => toggleAllergen(a)}
                  className={`rounded-full px-2.5 py-1 text-xs transition ${
                    allergens.includes(a)
                      ? "bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/50"
                      : "bg-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  {a}
                </button>
              ))}
            </div>
          </div>

          {status && (
            <p className="text-xs text-emerald-300">{status}</p>
          )}

          <button
            type="submit"
            disabled={saving}
            className="mt-auto rounded-lg bg-emerald-500 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Profile"}
          </button>
        </form>
      </div>
    </div>
  );
}
