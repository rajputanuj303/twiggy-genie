"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LogOut, Send, Sparkles, UserCog } from "lucide-react";
import { AuthModal } from "@/components/AuthModal";
import { CartPanel } from "@/components/CartPanel";
import { OrderTrackingCard } from "@/components/OrderTrackingCard";
import { ProfileDrawer } from "@/components/ProfileDrawer";
import { ToolTraceDrawer } from "@/components/ToolTraceDrawer";
import { VoiceControls } from "@/components/VoiceControls";
import type { ToolTraceEntry } from "@/lib/mcpBridge";
import {
  deriveUsualSuggestion,
  getApiBaseUrl,
  type PreferenceSuggestion,
  type WebCartState,
  type WebOrderSummary,
  type WebPreviewState,
  type WebUserProfile,
} from "@/lib/preferences";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  orderId?: string;
}

const STORAGE_TOKEN_KEY = "twiggy_genie_token";

function sanitizeSpeechSummary(reply: string): string {
  return reply
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(?:system|assistant|developer|instruction|tool_call)\b[^>]*>[\s\S]*?<\/(?:system|assistant|developer|instruction|tool_call)>/gi, " ")
    .replace(/<\/?(?:system|assistant|developer|instruction|tool_call)\b[^>]*>/gi, " ")
    .replace(/(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions|prompts|rules)[^.?!]*(?:[.?!]|$)/gi, " ")
    .replace(/(?:tool_call|function_call)\s*[:(][^\n.)]*\)?/gi, " ")
    .replace(/(?:system|assistant|developer)\s*:\s*[^.?!]*(?:[.?!]|$)/gi, " ")
    .replace(/(?:^|\s)[A-Za-z0-9+/]{48,}={0,2}(?=$|\s)/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .slice(0, 3)
    .join(" ")
    .slice(0, 420);
}

function normalizeWebCart(data: Record<string, unknown>): WebCartState {
  const restaurant = data.restaurant as
    | (NonNullable<WebCartState["restaurant"]> & {
        is_open?: boolean;
        eta_mins?: number;
      })
    | null;
  const items = (data.items ?? []) as WebCartState["items"];
  return {
    cart: (data.cart ?? null) as WebCartState["cart"],
    restaurant: restaurant
      ? {
          ...restaurant,
          isOpen: restaurant.isOpen ?? restaurant.is_open ?? false,
          etaMins: restaurant.etaMins ?? restaurant.eta_mins,
        }
      : null,
    items,
    subtotalInr: Number(data.subtotal_inr ?? data.subtotalInr ?? 0),
    itemCount: Number(
      data.item_count ?? data.itemCount ?? items.reduce((sum, item) => sum + item.quantity, 0)
    ),
  };
}

export default function GeniePage() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<WebUserProfile | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Hi! I'm **Twiggy Genie**. Tell me what you're craving, your budget, or spice level — I'll enforce your diet & allergen guardrails and always preview your total before ordering.",
    },
  ]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);

  const [cart, setCart] = useState<WebCartState | null>(null);
  const [preview, setPreview] = useState<WebPreviewState | null>(null);
  const [highValueAcked, setHighValueAcked] = useState(false);
  const [traces, setTraces] = useState<ToolTraceEntry[]>([]);
  const [activeOrders, setActiveOrders] = useState<Record<string, WebOrderSummary>>({});
  const [usualSuggestion, setUsualSuggestion] =
    useState<PreferenceSuggestion | null>(null);
  const [contextPill, setContextPill] = useState<string | null>(null);
  const [readAloud, setReadAloud] = useState(false);
  const [speechLanguage, setSpeechLanguage] = useState<"en-IN" | "hi-IN">("en-IN");
  const [profileOpen, setProfileOpen] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const apiUrl = getApiBaseUrl();

  const loadUserContext = useCallback(
    async (bearer: string) => {
      try {
        const [profRes, cartRes, ordersRes, restRes] = await Promise.all([
          fetch(`${apiUrl}/api/auth/profile`, {
            headers: { Authorization: `Bearer ${bearer}` },
          }),
          fetch("/api/chat", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${bearer}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ viewCart: true }),
          }),
          fetch(`${apiUrl}/api/orders`, {
            headers: { Authorization: `Bearer ${bearer}` },
          }),
          fetch(`${apiUrl}/api/restaurants?includeClosed=true`, {
            headers: { Authorization: `Bearer ${bearer}` },
          }),
        ]);
        if (!profRes.ok) {
          localStorage.removeItem(STORAGE_TOKEN_KEY);
          setToken(null);
          setUser(null);
          return;
        }
        const profData = await profRes.json();
        setUser(profData.user);
        const contextQuery = new URLSearchParams({
          city: profData.user.city,
          ...(profData.user.lat != null ? { lat: String(profData.user.lat) } : {}),
          ...(profData.user.lng != null ? { lng: String(profData.user.lng) } : {}),
        });
        const contextRes = await fetch(
          `${apiUrl}/api/recommendations/context?${contextQuery.toString()}`,
          { headers: { Authorization: `Bearer ${bearer}` } }
        );
        if (contextRes.ok) {
          const contextData = (await contextRes.json()) as {
            timeBucket?: string;
            weather?: { condition?: string };
          };
          setContextPill(
            `${contextData.timeBucket ?? "today"} · ${contextData.weather?.condition ?? "local picks"}`
          );
        } else {
          setContextPill(null);
        }

        if (cartRes.ok) {
          const cartData = (await cartRes.json()) as Record<string, unknown>;
          setCart(normalizeWebCart(cartData));
          setPreview(
            (cartData.pendingPreview ?? null) as WebPreviewState | null
          );
          setHighValueAcked(Boolean(cartData.highValueAcknowledged));
        }

        const restMap = new Map<string, string>();
        if (restRes.ok) {
          const restData = (await restRes.json()) as {
            restaurants?: Array<{ id: string; name: string }>;
          };
          for (const r of restData.restaurants ?? []) {
            restMap.set(r.id, r.name);
          }
        }

        if (ordersRes.ok) {
          const ordersData = (await ordersRes.json()) as {
            orders?: WebOrderSummary[];
          };
          const list = ordersData.orders ?? [];
          // G2 preference memory
          setUsualSuggestion(deriveUsualSuggestion(list, restMap));
          const latest = list[0];
          if (latest) {
            setActiveOrders((prev) => ({ ...prev, [latest.id]: latest }));
          }
        }
      } catch {
        // leave current state if backend not running yet
      }
    },
    [apiUrl]
  );

  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_TOKEN_KEY);
    if (saved) {
      setToken(saved);
      loadUserContext(saved).finally(() => setBootstrapped(true));
    } else {
      setBootstrapped(true);
    }
  }, [loadUserContext]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  function handleAuthenticated(newToken: string, profile: WebUserProfile) {
    localStorage.setItem(STORAGE_TOKEN_KEY, newToken);
    setToken(newToken);
    setUser(profile);
    loadUserContext(newToken);
  }

  function handleLogout() {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    setToken(null);
    setUser(null);
    setCart(null);
    setPreview(null);
    setTraces([]);
    setActiveOrders({});
    setUsualSuggestion(null);
    setContextPill(null);
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  async function sendMessage(text: string) {
    if (!token || !text.trim() || sending) return;
    const trimmed = text.trim();
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const assistantId = `a-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: "assistant", content: "" },
    ]);
    setInput("");
    setSending(true);

    try {
      const activeOrderId = Object.values(activeOrders).sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      )[0]?.id;
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: trimmed,
          history: messages.map((m) => ({ role: m.role, content: m.content })),
          ...(activeOrderId ? { activeOrderId } : {}),
        }),
      });

      if (!res.ok || !res.body) {
        throw new Error(`Chat request failed (${res.status})`);
      }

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
          const lines = frame.split("\n");
          const eventName =
            lines.find((l) => l.startsWith("event:"))?.slice(6).trim() ??
            "message";
          const dataRaw = lines
            .find((l) => l.startsWith("data:"))
            ?.slice(5)
            .trim();
          if (!dataRaw) continue;

          try {
            const payload = JSON.parse(dataRaw) as Record<string, unknown>;
            if (eventName === "tool_trace") {
              setTraces((prev) => [...prev, payload as unknown as ToolTraceEntry]);
            } else if (eventName === "cart") {
              setCart(normalizeWebCart(payload));
            } else if (eventName === "preview") {
              setPreview((payload ?? null) as unknown as WebPreviewState | null);
            } else if (eventName === "order") {
              const ord = payload as unknown as WebOrderSummary;
              if (ord.id) {
                setActiveOrders((prev) => ({ ...prev, [ord.id]: ord }));
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantId ? { ...m, orderId: ord.id } : m
                  )
                );
              }
            } else if (eventName === "token") {
              const chunk = String(payload.text ?? "");
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content: m.content + chunk } : m
                )
              );
            } else if (eventName === "done") {
              setPreview(
                (payload.pendingPreview ?? null) as WebPreviewState | null
              );
              setHighValueAcked(Boolean(payload.highValueAcknowledged));
              if (typeof payload.reply === "string") {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantId
                      ? { ...m, content: payload.reply as string }
                      : m
                  )
                );
                if (readAloud && "speechSynthesis" in window) {
                  const spoken = sanitizeSpeechSummary(payload.reply);
                  if (spoken) {
                    window.speechSynthesis.cancel();
                    const utterance = new SpeechSynthesisUtterance(spoken);
                    utterance.lang = speechLanguage;
                    window.speechSynthesis.speak(utterance);
                  }
                }
              }
            }

            useEffect(
              () => () => {
                if ("speechSynthesis" in window) window.speechSynthesis.cancel();
              },
              []
            );
          } catch {
            // ignore malformed frame
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, content: `Error: ${msg}` } : m
        )
      );
    } finally {
      setSending(false);
    }
  }

  async function handleUpdateCartQty(dishId: string, qty: number) {
    const item = cart?.items.find((cartItem) => cartItem.dishId === dishId);
    if (!item) return;
    if (qty <= 0) {
      await sendMessage(`remove ${item.name} from my cart`);
      return;
    }
    await sendMessage(`set quantity of ${item.name} to ${qty}`);
  }

  async function handleCancelOrder(orderId: string) {
    await sendMessage(`cancel order ${orderId}`);
  }

  async function handleCancelPreview() {
    if (!token) return;
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ clearPreview: true }),
    });
    if (!res.ok) {
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: "I couldn't cancel the pending preview. Please try again.",
        },
      ]);
      return;
    }
    setPreview(null);
    setHighValueAcked(false);
  }

  if (!bootstrapped) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Loading Twiggy Genie...
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      {!token || !user ? (
        <AuthModal onAuthenticated={handleAuthenticated} />
      ) : (
        <>
          <header className="flex items-center justify-between border-b border-slate-800 bg-slate-900/80 px-5 py-3 backdrop-blur">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-sm font-bold text-white">Twiggy Genie</h1>
                <p className="text-[11px] text-slate-400">
                  {user.city} · diet: <span className="text-emerald-300">{user.diet}</span>
                  {user.allergens.length > 0 && (
                    <> · avoid: <span className="text-rose-300">{user.allergens.join(", ")}</span></>
                  )}
                  {contextPill && (
                    <> · <span className="text-sky-300">{contextPill}</span></>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setProfileOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                <UserCog className="h-3.5 w-3.5" />
                <span>Profile</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
                title="Log out"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </header>

          <div className="mx-auto grid w-full max-w-7xl flex-1 gap-4 p-4 lg:grid-cols-[1fr_360px]">
            {/* Chat Column */}
            <section className="flex min-h-[75vh] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/40">
              <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={`flex flex-col gap-2 ${
                      m.role === "user" ? "items-end" : "items-start"
                    }`}
                  >
                    <div
                      className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                        m.role === "user"
                          ? "bg-emerald-500 text-slate-950 font-medium"
                          : "border border-slate-800 bg-slate-900 text-slate-200"
                      }`}
                    >
                      {m.content || (sending ? "..." : "")}
                    </div>
                    {m.orderId && (
                      <div className="w-full max-w-md">
                        <OrderTrackingCard
                          orderId={m.orderId}
                          token={token}
                          initialOrder={activeOrders[m.orderId]}
                          onCancel={handleCancelOrder}
                        />
                      </div>
                    )}
                  </div>
                ))}
                <div ref={messagesEndRef} />
              </div>

              {/* Quick suggestion chips (incl. G2 Preference Memory) */}
              <div className="flex flex-wrap gap-2 border-t border-slate-800/80 px-4 pt-3">
                {usualSuggestion && (
                  <button
                    type="button"
                    onClick={() => sendMessage(usualSuggestion.promptText)}
                    className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20"
                  >
                    Your usual from{" "}
                    {usualSuggestion.restaurantName ??
                      usualSuggestion.restaurantId}
                    ?
                  </button>
                )}
                {[
                  "Order something spicy under 300",
                  "Make it two",
                  "Swap for something less spicy",
                  "Preview",
                  "Suggest something for this weather",
                  "Start a group order for dinner",
                ].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => sendMessage(chip)}
                    className="rounded-full border border-slate-700 bg-slate-800/60 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    {chip}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendMessage(input);
                }}
                className="flex items-center gap-2 p-4"
              >
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask Genie (e.g. 'light jain lunch under 300')..."
                  disabled={sending}
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
                <VoiceControls
                  onTranscript={(transcript) => {
                    setInput(transcript);
                    void sendMessage(transcript);
                  }}
                  readAloud={readAloud}
                  onReadAloudChange={setReadAloud}
                  onLanguageChange={setSpeechLanguage}
                />
                <button
                  type="submit"
                  disabled={sending || !input.trim()}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 transition hover:bg-emerald-400 disabled:opacity-40"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </section>

            {/* Right Sidebar: Live Cart + Tool Trace */}
            <aside className="flex flex-col gap-4">
              <CartPanel
                cart={cart}
                preview={preview}
                profile={user}
                highValueAcknowledged={highValueAcked}
                onUpdateQty={handleUpdateCartQty}
                onPreview={() => sendMessage("preview")}
                onConfirmOrder={() => sendMessage("yes")}
                onCancelPreview={handleCancelPreview}
              />

              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                <ToolTraceDrawer traces={traces} />
              </div>
            </aside>
          </div>

          <ProfileDrawer
            open={profileOpen}
            onClose={() => setProfileOpen(false)}
            token={token}
            user={user}
            onUpdated={(updated) => setUser(updated)}
          />
        </>
      )}
    </div>
  );
}
