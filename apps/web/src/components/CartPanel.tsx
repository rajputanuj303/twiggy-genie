"use client";

import { AlertTriangle, Clock, ShieldCheck, ShoppingBag, Trash2 } from "lucide-react";
import type { WebCartState, WebPreviewState, WebUserProfile } from "@/lib/preferences";

interface CartPanelProps {
  cart: WebCartState | null;
  preview: WebPreviewState | null;
  profile: WebUserProfile;
  highValueAcknowledged: boolean;
  onUpdateQty: (dishId: string, qty: number) => void;
  onPreview: () => void;
  onConfirmOrder: () => void;
  onCancelPreview: () => void;
}

export function CartPanel({
  cart,
  preview,
  profile,
  highValueAcknowledged,
  onUpdateQty,
  onPreview,
  onConfirmOrder,
  onCancelPreview,
}: CartPanelProps) {
  const items = cart?.items ?? [];
  const subtotal = cart?.subtotalInr ?? 0;
  const isHighValue = subtotal > 2000;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold text-white">
          <ShoppingBag className="h-4 w-4 text-emerald-400" />
          <span>Live Cart</span>
        </div>
        {cart?.restaurant && (
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              cart.restaurant.isOpen
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-rose-500/15 text-rose-300"
            }`}
          >
            {cart.restaurant.isOpen ? "Open" : "Closed"}
          </span>
        )}
      </div>

      {/* Active guardrail badges */}
      <div className="flex flex-wrap gap-1.5">
        <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-emerald-300">
          <ShieldCheck className="h-3 w-3" />
          Diet: {profile.diet}
        </span>
        {profile.allergens.length > 0 && (
          <span className="rounded bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-300">
            No: {profile.allergens.join(", ")}
          </span>
        )}
        {isHighValue && (
          <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300">
            <AlertTriangle className="h-3 w-3" />
            &gt; ₹2,000 ack
          </span>
        )}
      </div>

      {cart?.restaurant && (
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span className="truncate font-medium text-slate-200">
            {cart.restaurant.name}
          </span>
          {(preview?.eta_mins ?? cart.restaurant.etaMins) && (
            <span className="inline-flex shrink-0 items-center gap-1">
              <Clock className="h-3 w-3" />~
              {preview?.eta_mins ?? cart.restaurant.etaMins} min
            </span>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <p className="py-4 text-center text-xs text-slate-500">
          Your cart is empty. Ask Genie for something tasty!
        </p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li
              key={item.dishId}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2 text-xs"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-200">{item.name}</p>
                <p className="text-slate-400">₹{item.unitPriceInr} each</p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onUpdateQty(item.dishId, item.quantity - 1)}
                  className="flex h-6 w-6 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-slate-700"
                >
                  -
                </button>
                <span className="w-5 text-center font-mono text-white">
                  {item.quantity}
                </span>
                <button
                  type="button"
                  onClick={() => onUpdateQty(item.dishId, item.quantity + 1)}
                  className="flex h-6 w-6 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-slate-700"
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateQty(item.dishId, 0)}
                  className="ml-1 text-slate-500 hover:text-rose-400"
                  title="Remove item"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {items.length > 0 && (
        <div className="space-y-2 border-t border-slate-800 pt-3 text-xs">
          <div className="flex justify-between text-slate-400">
            <span>Subtotal</span>
            <span className="font-mono text-white">₹{subtotal}</span>
          </div>

          {preview ? (
            <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
              <div className="flex justify-between text-slate-300">
                <span>Taxes & delivery</span>
                <span className="font-mono">
                  ₹{preview.taxes_inr + preview.delivery_fee_inr}
                </span>
              </div>
              <div className="flex justify-between font-semibold text-white">
                <span>Total</span>
                <span className="font-mono">₹{preview.total_inr}</span>
              </div>
              {preview.requires_high_value_ack && !highValueAcknowledged && (
                <p className="text-[11px] text-amber-300">
                  High-value order: click twice to explicitly confirm.
                </p>
              )}
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={onConfirmOrder}
                  className="flex-1 rounded-lg bg-emerald-500 py-1.5 font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  {preview.requires_high_value_ack && !highValueAcknowledged
                    ? "Confirm > ₹2,000 (1/2)"
                    : "Confirm & Place Order"}
                </button>
                <button
                  type="button"
                  onClick={onCancelPreview}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={onPreview}
              className="w-full rounded-lg bg-emerald-500 py-2 font-semibold text-slate-950 hover:bg-emerald-400"
            >
              Preview Order
            </button>
          )}
        </div>
      )}
    </div>
  );
}
