import { EventEmitter } from "node:events";
import type { OrderStatus } from "@twiggy/shared";
import type {
  CommerceStore,
  OrderEventRecord,
  OrderRecord,
} from "../store/types.js";

export const ORDER_TRANSITIONS: Readonly<
  Partial<Record<OrderStatus, { next: OrderStatus; note: string }>>
> = {
  PLACED: { next: "ACCEPTED", note: "Restaurant accepted the order." },
  ACCEPTED: { next: "PREPARING", note: "Kitchen is preparing your dishes." },
  PREPARING: {
    next: "OUT_FOR_DELIVERY",
    note: "Courier picked up the order and is on the way.",
  },
  OUT_FOR_DELIVERY: { next: "DELIVERED", note: "Order delivered." },
};

export interface OrderUpdatePayload {
  order: OrderRecord;
  event: OrderEventRecord;
}

export interface OrderSimulatorOptions {
  /** Minimum elapsed ms in current state before advancing to the next state. */
  stepDelayMs?: number;
  /** Polling tick interval in ms. */
  pollIntervalMs?: number;
  /** Fast-forward demo mode flag (overrides defaults to short intervals). */
  demoFast?: boolean;
}

export class OrderSimulator {
  private readonly emitter = new EventEmitter();
  private timer: NodeJS.Timeout | null = null;
  private runningTick = false;
  readonly stepDelayMs: number;
  readonly pollIntervalMs: number;
  readonly demoFast: boolean;

  constructor(
    private readonly store: CommerceStore,
    options: OrderSimulatorOptions = {}
  ) {
    this.demoFast =
      options.demoFast ??
      process.env.ORDER_SIM_DEMO_FAST?.trim().toLowerCase() === "true";

    const envStep = Number(process.env.ORDER_SIM_STEP_MS);
    const envPoll = Number(process.env.ORDER_SIM_POLL_MS);

    this.stepDelayMs =
      options.stepDelayMs ??
      (Number.isFinite(envStep) && envStep > 0
        ? envStep
        : this.demoFast
          ? 2_000
          : 30_000);

    this.pollIntervalMs =
      options.pollIntervalMs ??
      (Number.isFinite(envPoll) && envPoll > 0
        ? envPoll
        : this.demoFast
          ? 1_000
          : 5_000);

    this.emitter.setMaxListeners(100);
  }

  emitUpdate(payload: OrderUpdatePayload): void {
    this.emitter.emit(`order:${payload.order.id}`, payload);
  }

  subscribe(
    orderId: string,
    handler: (payload: OrderUpdatePayload) => void
  ): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, handler);
    return () => {
      this.emitter.off(channel, handler);
    };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        console.error("[order-sim] Tick error:", err);
      });
    }, this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(now: Date = new Date()): Promise<OrderUpdatePayload[]> {
    if (this.runningTick) return [];
    this.runningTick = true;
    const updates: OrderUpdatePayload[] = [];
    try {
      const active = await this.store.listActiveOrders();
      for (const order of active) {
        const transition = ORDER_TRANSITIONS[order.status];
        if (!transition) continue;
        const elapsedMs = now.getTime() - order.updatedAt.getTime();
        if (elapsedMs < this.stepDelayMs) continue;

        const result = await this.store.transitionOrderStatus({
          orderId: order.id,
          nextStatus: transition.next,
          note: transition.note,
          allowedFrom: [order.status],
          now,
        });
        if (result) {
          this.emitUpdate(result);
          updates.push(result);
        }
      }
    } finally {
      this.runningTick = false;
    }
    return updates;
  }
}
