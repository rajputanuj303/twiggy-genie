"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Clock, PackageCheck, XCircle } from "lucide-react";
import { getApiBaseUrl, type WebOrderSummary } from "@/lib/preferences";

const LIFECYCLE = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

interface OrderTrackingCardProps {
  orderId: string;
  token: string;
  initialOrder?: WebOrderSummary;
  onCancel?: (orderId: string) => void;
}

export function OrderTrackingCard({
  orderId,
  token,
  initialOrder,
  onCancel,
}: OrderTrackingCardProps) {
  const [order, setOrder] = useState<WebOrderSummary | null>(
    initialOrder ?? null
  );
  const [lastNote, setLastNote] = useState<string>("");

  useEffect(() => {
    const controller = new AbortController();
    const url = `${getApiBaseUrl()}/api/orders/${encodeURIComponent(orderId)}/stream`;

    async function connect() {
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";

          for (const frame of frames) {
            const dataLine = frame
              .split("\n")
              .find((line) => line.startsWith("data:"));
            if (!dataLine) continue;
            try {
              const payload = JSON.parse(dataLine.slice(5).trim()) as {
                order?: WebOrderSummary;
                event?: { note?: string };
                events?: Array<{ note?: string }>;
              };
              if (payload.order) setOrder(payload.order);
              const note =
                payload.event?.note ??
                payload.events?.[payload.events.length - 1]?.note;
              if (note) setLastNote(note);
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      } catch {
        // stream aborted or closed
      }
    }

    connect();
    return () => controller.abort();
  }, [orderId, token]);

  const status = order?.status ?? "PLACED";
  const isCancelled = status === "CANCELLED";
  const canCancel = ["PLACED", "ACCEPTED", "PREPARING"].includes(status);
  const stepIndex = LIFECYCLE.indexOf(status as (typeof LIFECYCLE)[number]);

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-900/80 p-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {isCancelled ? (
            <XCircle className="h-4 w-4 text-rose-400" />
          ) : status === "DELIVERED" ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          ) : (
            <PackageCheck className="h-4 w-4 text-emerald-400" />
          )}
          <span className="font-semibold text-white">Live Order Tracking</span>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            isCancelled
              ? "bg-rose-500/20 text-rose-300"
              : "bg-emerald-500/15 text-emerald-300"
          }`}
        >
          {status}
        </span>
      </div>

      <p className="mt-1 font-mono text-[10px] text-slate-400">
        ID: {orderId}
      </p>

      {!isCancelled && (
        <div className="mt-3 grid grid-cols-5 gap-1">
          {LIFECYCLE.map((step, idx) => (
            <div key={step} className="space-y-1">
              <div
                className={`h-1.5 rounded-full transition-colors ${
                  idx <= stepIndex ? "bg-emerald-500" : "bg-slate-800"
                }`}
              />
              <p className="truncate text-[9px] text-slate-400">
                {step.replace(/_/g, " ")}
              </p>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between text-slate-300">
        <span>{lastNote || "Subscribed to live updates..."}</span>
        {order?.etaMins && !isCancelled && status !== "DELIVERED" && (
          <span className="inline-flex shrink-0 items-center gap-1 text-slate-400">
            <Clock className="h-3 w-3" />~{order.etaMins} min
          </span>
        )}
      </div>

      {canCancel && onCancel && (
        <button
          type="button"
          onClick={() => onCancel(orderId)}
          className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
        >
          Cancel Order
        </button>
      )}
    </div>
  );
}
