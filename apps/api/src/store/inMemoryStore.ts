import { randomUUID } from "node:crypto";
import type { OrderItemSnapshot, OrderStatus } from "@twiggy/shared";
import type {
  ApiTokenRecord,
  CartItemRecord,
  CartRecord,
  CartWithDetails,
  CommerceStore,
  DishRecord,
  GroupOrderItemRecord,
  GroupOrderRecord,
  GroupOrderStatus,
  OrderConfirmationRecord,
  OrderEventRecord,
  OrderRecord,
  RestaurantRecord,
  UserRecord,
} from "./types.js";

/**
 * In-memory CommerceStore implementation matching DrizzleCommerceStore semantics
 * for fast, deterministic integration testing without requiring a live PostgreSQL instance.
 */
export class InMemoryCommerceStore implements CommerceStore {
  users = new Map<string, UserRecord>();
  tokens = new Map<string, ApiTokenRecord>();
  restaurants = new Map<string, RestaurantRecord>();
  dishes = new Map<string, DishRecord>();
  carts = new Map<string, CartRecord>(); // keyed by userId
  cartItems = new Map<string, CartItemRecord[]>(); // keyed by cartId
  confirmations = new Map<string, OrderConfirmationRecord>();
  orders = new Map<string, OrderRecord>();
  orderEvents = new Map<string, OrderEventRecord[]>();
  groupOrders = new Map<string, GroupOrderRecord>();
  groupOrderItems = new Map<string, GroupOrderItemRecord[]>();

  constructor(seed?: {
    restaurants?: RestaurantRecord[];
    dishes?: DishRecord[];
  }) {
    for (const r of seed?.restaurants ?? []) {
      this.restaurants.set(r.id, r);
    }
    for (const d of seed?.dishes ?? []) {
      this.dishes.set(d.id, d);
    }
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const lower = email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email.toLowerCase() === lower) return u;
    }
    return null;
  }

  async createUser(
    input: Parameters<CommerceStore["createUser"]>[0]
  ): Promise<UserRecord> {
    if (await this.findUserByEmail(input.email)) {
      throw Object.assign(new Error("Email is already registered"), {
        code: "23505",
        constraint: "users_email_lower_unique_idx",
      });
    }
    const user: UserRecord = {
      id: randomUUID(),
      email: input.email.toLowerCase(),
      passwordHash: input.passwordHash,
      name: input.name,
      address: input.address,
      city: input.city,
      lat: input.lat,
      lng: input.lng,
      diet: input.diet,
      allergens: [...input.allergens],
      defaultBudgetInr: input.defaultBudgetInr,
      createdAt: new Date(),
    };
    this.users.set(user.id, user);
    return user;
  }

  async updateUser(
    id: string,
    patch: Parameters<CommerceStore["updateUser"]>[1]
  ): Promise<UserRecord | null> {
    const existing = this.users.get(id);
    if (!existing) return null;
    const updated: UserRecord = {
      ...existing,
      ...patch,
      allergens: patch.allergens ? [...patch.allergens] : existing.allergens,
    };
    this.users.set(id, updated);
    return updated;
  }

  async createApiToken(
    input: Parameters<CommerceStore["createApiToken"]>[0]
  ): Promise<ApiTokenRecord> {
    const record: ApiTokenRecord = {
      id: randomUUID(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      label: input.label,
      expiresAt: input.expiresAt,
      revokedAt: null,
    };
    this.tokens.set(record.tokenHash, record);
    return record;
  }

  async findActiveApiToken(tokenHash: string): Promise<ApiTokenRecord | null> {
    const record = this.tokens.get(tokenHash);
    if (!record) return null;
    if (record.revokedAt) return null;
    if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return record;
  }

  async listRestaurants(): Promise<RestaurantRecord[]> {
    return [...this.restaurants.values()].sort((a, b) =>
      a.id.localeCompare(b.id)
    );
  }

  async getRestaurantById(id: string): Promise<RestaurantRecord | null> {
    return this.restaurants.get(id) ?? null;
  }

  async listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]> {
    return [...this.dishes.values()]
      .filter((d) => d.restaurantId === restaurantId)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async listAllDishes(): Promise<DishRecord[]> {
    return [...this.dishes.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  async getDishById(id: string): Promise<DishRecord | null> {
    return this.dishes.get(id) ?? null;
  }

  async getCartWithDetails(userId: string): Promise<CartWithDetails | null> {
    const cart = this.carts.get(userId);
    if (!cart) return null;
    const restaurant = this.restaurants.get(cart.restaurantId);
    if (!restaurant) return null;
    const items = (this.cartItems.get(cart.id) ?? [])
      .map((item) => {
        const dish = this.dishes.get(item.dishId);
        return dish ? { ...item, dish } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.dishId.localeCompare(b.dishId));

    return { cart, restaurant, items };
  }

  async upsertCartItem(
    input: Parameters<CommerceStore["upsertCartItem"]>[0]
  ): Promise<CartWithDetails> {
    const now = new Date();
    let cart = this.carts.get(input.userId);
    if (!cart) {
      cart = {
        id: randomUUID(),
        userId: input.userId,
        restaurantId: input.restaurantId,
        updatedAt: now,
      };
      this.carts.set(input.userId, cart);
      this.cartItems.set(cart.id, []);
    } else if (cart.restaurantId !== input.restaurantId) {
      if (!input.clearExisting) {
        throw new Error("CART_RESTAURANT_CONFLICT");
      }
      cart = { ...cart, restaurantId: input.restaurantId, updatedAt: now };
      this.carts.set(input.userId, cart);
      this.cartItems.set(cart.id, []);
    } else {
      cart = { ...cart, updatedAt: now };
      this.carts.set(input.userId, cart);
    }

    const list = this.cartItems.get(cart.id) ?? [];
    const existingIdx = list.findIndex((i) => i.dishId === input.dishId);
    if (existingIdx >= 0) {
      list[existingIdx] = {
        ...list[existingIdx],
        quantity: list[existingIdx].quantity + input.quantity,
        unitPriceInr: input.unitPriceInr,
      };
    } else {
      list.push({
        id: randomUUID(),
        cartId: cart.id,
        dishId: input.dishId,
        quantity: input.quantity,
        unitPriceInr: input.unitPriceInr,
      });
    }
    this.cartItems.set(cart.id, list);

    const details = await this.getCartWithDetails(input.userId);
    if (!details) throw new Error("Failed to load cart");
    return details;
  }

  async updateCartItemQuantity(
    userId: string,
    dishId: string,
    quantity: number
  ): Promise<CartWithDetails | null> {
    const cart = this.carts.get(userId);
    if (!cart) return null;
    if (quantity <= 0) {
      return this.deleteCartItem(userId, dishId);
    }
    const list = this.cartItems.get(cart.id) ?? [];
    const idx = list.findIndex((i) => i.dishId === dishId);
    if (idx < 0) return null;
    list[idx] = { ...list[idx], quantity };
    this.cartItems.set(cart.id, list);
    this.carts.set(userId, { ...cart, updatedAt: new Date() });
    return this.getCartWithDetails(userId);
  }

  async replaceCartItem(input: {
    userId: string;
    dishId: string;
    replacementDishId: string;
    quantity: number;
    unitPriceInr: number;
  }): Promise<CartWithDetails | null> {
    const cart = this.carts.get(input.userId);
    if (!cart) return null;
    const list = this.cartItems.get(cart.id) ?? [];
    const currentIdx = list.findIndex((item) => item.dishId === input.dishId);
    if (currentIdx < 0) return null;

    const current = list[currentIdx];
    const remaining = list.filter((item) => item.dishId !== input.dishId);
    const replacement = remaining.find(
      (item) => item.dishId === input.replacementDishId
    );
    if (replacement) {
      replacement.quantity += input.quantity;
      replacement.unitPriceInr = input.unitPriceInr;
    } else {
      remaining.push({
        id: randomUUID(),
        cartId: cart.id,
        dishId: input.replacementDishId,
        quantity: input.quantity,
        unitPriceInr: input.unitPriceInr,
      });
    }
    this.cartItems.set(cart.id, remaining);
    this.carts.set(input.userId, { ...cart, updatedAt: new Date() });
    const details = await this.getCartWithDetails(input.userId);
    if (!details) throw new Error(`Failed to load cart after replacing ${current.dishId}`);
    return details;
  }

  async deleteCartItem(
    userId: string,
    dishId: string
  ): Promise<CartWithDetails | null> {
    const cart = this.carts.get(userId);
    if (!cart) return null;
    const list = (this.cartItems.get(cart.id) ?? []).filter(
      (i) => i.dishId !== dishId
    );
    if (list.length === 0) {
      this.cartItems.delete(cart.id);
      this.carts.delete(userId);
      return null;
    }
    this.cartItems.set(cart.id, list);
    this.carts.set(userId, { ...cart, updatedAt: new Date() });
    return this.getCartWithDetails(userId);
  }

  async clearCart(userId: string): Promise<void> {
    const cart = this.carts.get(userId);
    if (cart) {
      this.cartItems.delete(cart.id);
      this.carts.delete(userId);
    }
  }

  async createOrderConfirmation(
    input: Parameters<CommerceStore["createOrderConfirmation"]>[0]
  ): Promise<OrderConfirmationRecord> {
    const record: OrderConfirmationRecord = {
      id: randomUUID(),
      userId: input.userId,
      cartSnapshotHash: input.cartSnapshotHash,
      restaurantId: input.restaurantId,
      subtotalInr: input.subtotalInr,
      requiresHighValueAck: input.requiresHighValueAck,
      expiresAt: input.expiresAt,
      usedAt: null,
    };
    this.confirmations.set(record.id, record);
    return record;
  }

  async getOrderConfirmationById(
    id: string,
    userId: string
  ): Promise<OrderConfirmationRecord | null> {
    const confirmation = this.confirmations.get(id);
    return confirmation?.userId === userId ? confirmation : null;
  }

  async markConfirmationUsed(
    id: string,
    userId: string,
    usedAt: Date
  ): Promise<boolean> {
    const rec = this.confirmations.get(id);
    if (!rec || rec.userId !== userId || rec.usedAt) return false;
    this.confirmations.set(id, { ...rec, usedAt });
    return true;
  }

  async createOrderFromConfirmation(input: {
    userId: string;
    restaurantId: string;
    totalInr: number;
    etaMins: number;
    itemsJson: OrderItemSnapshot[];
    confirmationId: string;
    now: Date;
  }): Promise<{ order: OrderRecord; event: OrderEventRecord }> {
    const conf = this.confirmations.get(input.confirmationId);
    if (!conf || conf.userId !== input.userId) {
      throw new Error("CONFIRMATION_NOT_FOUND");
    }
    if (conf.usedAt) {
      throw new Error("CONFIRMATION_ALREADY_USED");
    }
    this.confirmations.set(input.confirmationId, { ...conf, usedAt: input.now });

    const order: OrderRecord = {
      id: randomUUID(),
      userId: input.userId,
      restaurantId: input.restaurantId,
      status: "PLACED",
      totalInr: input.totalInr,
      etaMins: input.etaMins,
      itemsJson: input.itemsJson,
      confirmationId: input.confirmationId,
      createdAt: input.now,
      updatedAt: input.now,
    };
    const event: OrderEventRecord = {
      id: randomUUID(),
      orderId: order.id,
      status: "PLACED",
      note: "Order placed and confirmed.",
      createdAt: input.now,
    };
    this.orders.set(order.id, order);
    this.orderEvents.set(order.id, [event]);
    await this.clearCart(input.userId);
    await this.markMergedGroupOrdersOrdered(input.userId, input.restaurantId);
    return { order, event };
  }

  async listOrdersByUser(userId: string): Promise<OrderRecord[]> {
    return [...this.orders.values()]
      .filter((o) => o.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async getOrderById(id: string, userId: string): Promise<OrderRecord | null> {
    const order = this.orders.get(id);
    return order?.userId === userId ? order : null;
  }

  async getOrderEvents(
    orderId: string,
    userId: string
  ): Promise<OrderEventRecord[]> {
    const order = this.orders.get(orderId);
    if (!order || order.userId !== userId) return [];
    return [...(this.orderEvents.get(orderId) ?? [])].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
    );
  }

  async transitionOrderStatus(input: {
    orderId: string;
    userId?: string;
    nextStatus: OrderStatus;
    note: string;
    allowedFrom?: readonly OrderStatus[];
    now?: Date;
  }): Promise<{ order: OrderRecord; event: OrderEventRecord } | null> {
    const existing = this.orders.get(input.orderId);
    if (!existing) return null;
    if (input.userId && existing.userId !== input.userId) return null;
    if (
      input.allowedFrom &&
      input.allowedFrom.length > 0 &&
      !input.allowedFrom.includes(existing.status)
    ) {
      return null;
    }
    const now = input.now ?? new Date();
    const order: OrderRecord = {
      ...existing,
      status: input.nextStatus,
      updatedAt: now,
    };
    const event: OrderEventRecord = {
      id: randomUUID(),
      orderId: order.id,
      status: input.nextStatus,
      note: input.note,
      createdAt: now,
    };
    this.orders.set(order.id, order);
    const list = this.orderEvents.get(order.id) ?? [];
    list.push(event);
    this.orderEvents.set(order.id, list);
    return { order, event };
  }

  async listActiveOrders(): Promise<OrderRecord[]> {
    return [...this.orders.values()].filter((o) =>
      ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"].includes(o.status)
    );
  }

  async createGroupOrder(
    input: Parameters<CommerceStore["createGroupOrder"]>[0]
  ): Promise<GroupOrderRecord> {
    const record: GroupOrderRecord = {
      id: randomUUID(),
      shareCode: input.shareCode,
      hostUserId: input.hostUserId,
      restaurantId: input.restaurantId,
      status: "OPEN",
      expiresAt: input.expiresAt,
      createdAt: new Date(),
    };
    this.groupOrders.set(record.shareCode, record);
    this.groupOrderItems.set(record.id, []);
    return record;
  }

  async getGroupOrderByCode(shareCode: string): Promise<GroupOrderRecord | null> {
    return this.groupOrders.get(shareCode) ?? null;
  }

  async listGroupOrderItems(
    groupOrderId: string
  ): Promise<GroupOrderItemRecord[]> {
    return [...(this.groupOrderItems.get(groupOrderId) ?? [])];
  }

  async createGroupOrderItem(
    input: Parameters<CommerceStore["createGroupOrderItem"]>[0]
  ): Promise<GroupOrderItemRecord> {
    const group = [...this.groupOrders.values()].find(
      (candidate) => candidate.id === input.groupOrderId
    );
    if (
      !group ||
      group.status !== "OPEN" ||
      group.expiresAt.getTime() <= Date.now()
    ) {
      throw new Error("GROUP_ORDER_NOT_OPEN");
    }
    const item: GroupOrderItemRecord = { id: randomUUID(), ...input };
    const items = this.groupOrderItems.get(input.groupOrderId);
    if (!items) throw new Error("GROUP_ORDER_NOT_FOUND");
    items.push(item);
    return item;
  }

  async transitionGroupOrderStatus(
    id: string,
    from: GroupOrderStatus,
    to: GroupOrderStatus
  ): Promise<boolean> {
    for (const [code, group] of this.groupOrders) {
      if (group.id === id && group.status === from) {
        this.groupOrders.set(code, { ...group, status: to });
        return true;
      }
    }
    return false;
  }

  async mergeGroupOrderToCart(input: {
    hostUserId: string;
    groupOrderId: string;
    restaurantId: string;
    expectedItemCount: number;
    items: Array<{ dishId: string; quantity: number; unitPriceInr: number }>;
  }): Promise<boolean> {
    const group = [...this.groupOrders.values()].find(
      (candidate) => candidate.id === input.groupOrderId
    );
    if (
      !group ||
      group.hostUserId !== input.hostUserId ||
      group.restaurantId !== input.restaurantId ||
      group.status !== "OPEN" ||
      group.expiresAt.getTime() <= Date.now()
    ) {
      return false;
    }
    if (
      (this.groupOrderItems.get(group.id)?.length ?? 0) !==
      input.expectedItemCount
    ) {
      return false;
    }
    const existingCart = this.carts.get(input.hostUserId);
    if (existingCart && existingCart.restaurantId !== input.restaurantId) {
      throw new Error("CART_RESTAURANT_CONFLICT");
    }

    const now = new Date();
    const cart =
      existingCart ??
      ({
        id: randomUUID(),
        userId: input.hostUserId,
        restaurantId: input.restaurantId,
        updatedAt: now,
      } satisfies CartRecord);
    const items = [...(this.cartItems.get(cart.id) ?? [])];
    for (const inputItem of input.items) {
      const current = items.find((item) => item.dishId === inputItem.dishId);
      if (current) {
        current.quantity += inputItem.quantity;
        current.unitPriceInr = inputItem.unitPriceInr;
      } else {
        items.push({
          id: randomUUID(),
          cartId: cart.id,
          ...inputItem,
        });
      }
    }
    const updatedCart = { ...cart, updatedAt: now };
    this.carts.set(input.hostUserId, updatedCart);
    this.cartItems.set(cart.id, items);
    this.groupOrders.set(group.shareCode, { ...group, status: "LOCKED" });
    return true;
  }

  async markMergedGroupOrdersOrdered(
    hostUserId: string,
    restaurantId: string
  ): Promise<void> {
    for (const [code, group] of this.groupOrders) {
      if (
        group.hostUserId === hostUserId &&
        group.restaurantId === restaurantId &&
        group.status === "LOCKED"
      ) {
        this.groupOrders.set(code, { ...group, status: "ORDERED" });
      }
    }
  }
}
