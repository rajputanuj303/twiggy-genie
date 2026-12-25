import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { OrderItemSnapshot, OrderStatus } from "@twiggy/shared";
import {
  apiTokens,
  cartItems,
  carts,
  dishes,
  getDb,
  groupOrderItems,
  groupOrders,
  orderConfirmations,
  orderEvents,
  orders,
  restaurants,
  users,
} from "../db/index.js";
import type {
  ApiTokenRecord,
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

const restaurantColumns = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
  lat: restaurants.lat,
  lng: restaurants.lng,
  isOpen: restaurants.isOpen,
  rating: restaurants.rating,
  cuisines: restaurants.cuisines,
  description: restaurants.sanitizedDescription,
  sanitizedDescription: restaurants.sanitizedDescription,
  promptInjectionFlagged: restaurants.promptInjectionFlagged,
  openHours: restaurants.openHours,
  priceBand: restaurants.priceBand,
};

const dishColumns = {
  id: dishes.id,
  restaurantId: dishes.restaurantId,
  name: dishes.name,
  description: dishes.sanitizedDescription,
  sanitizedDescription: dishes.sanitizedDescription,
  promptInjectionFlagged: dishes.promptInjectionFlagged,
  cuisine: dishes.cuisine,
  isVeg: dishes.isVeg,
  isJain: dishes.isJain,
  isEgg: dishes.isEgg,
  spiceLevel: dishes.spiceLevel,
  allergens: dishes.allergens,
  priceInr: dishes.priceInr,
  prepTimeMins: dishes.prepTimeMins,
  rating: dishes.rating,
  available: dishes.available,
};

export class DrizzleCommerceStore implements CommerceStore {
  async findUserById(id: string): Promise<UserRecord | null> {
    const db = getDb();
    const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ?? null;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = lower(${email})`)
      .limit(1);
    return row ?? null;
  }

  async createUser(
    input: Parameters<CommerceStore["createUser"]>[0]
  ): Promise<UserRecord> {
    const db = getDb();
    const [row] = await db
      .insert(users)
      .values({
        email: input.email.toLowerCase(),
        passwordHash: input.passwordHash,
        name: input.name,
        address: input.address,
        city: input.city,
        lat: input.lat,
        lng: input.lng,
        diet: input.diet,
        allergens: input.allergens,
        defaultBudgetInr: input.defaultBudgetInr,
      })
      .returning();
    return row;
  }

  async updateUser(
    id: string,
    patch: Parameters<CommerceStore["updateUser"]>[1]
  ): Promise<UserRecord | null> {
    const db = getDb();
    const [row] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, id))
      .returning();
    return row ?? null;
  }

  async createApiToken(
    input: Parameters<CommerceStore["createApiToken"]>[0]
  ): Promise<ApiTokenRecord> {
    const db = getDb();
    const [row] = await db.insert(apiTokens).values(input).returning();
    return row;
  }

  async findActiveApiToken(tokenHash: string): Promise<ApiTokenRecord | null> {
    const db = getDb();
    const now = new Date();
    const [row] = await db
      .select()
      .from(apiTokens)
      .where(
        and(
          eq(apiTokens.tokenHash, tokenHash),
          isNull(apiTokens.revokedAt),
          or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now))
        )
      )
      .limit(1);
    return row ?? null;
  }

  async listRestaurants(): Promise<RestaurantRecord[]> {
    const db = getDb();
    return db.select(restaurantColumns).from(restaurants).orderBy(asc(restaurants.id));
  }

  async getRestaurantById(id: string): Promise<RestaurantRecord | null> {
    const db = getDb();
    const [row] = await db
      .select(restaurantColumns)
      .from(restaurants)
      .where(eq(restaurants.id, id))
      .limit(1);
    return row ?? null;
  }

  async listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]> {
    const db = getDb();
    return db
      .select(dishColumns)
      .from(dishes)
      .where(eq(dishes.restaurantId, restaurantId))
      .orderBy(asc(dishes.id));
  }

  async listAllDishes(): Promise<DishRecord[]> {
    const db = getDb();
    return db.select(dishColumns).from(dishes).orderBy(asc(dishes.id));
  }

  async getDishById(id: string): Promise<DishRecord | null> {
    const db = getDb();
    const [row] = await db
      .select(dishColumns)
      .from(dishes)
      .where(eq(dishes.id, id))
      .limit(1);
    return row ?? null;
  }

  async getCartWithDetails(userId: string): Promise<CartWithDetails | null> {
    const db = getDb();
    const [cart] = await db
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    if (!cart) return null;

    const restaurant = await this.getRestaurantById(cart.restaurantId);
    if (!restaurant) return null;

    const items = await db
      .select()
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .orderBy(asc(cartItems.dishId));

    if (items.length === 0) {
      return { cart, restaurant, items: [] };
    }

    const dishRows = await db
      .select(dishColumns)
      .from(dishes)
      .where(
        inArray(
          dishes.id,
          items.map((i) => i.dishId)
        )
      );
    const dishMap = new Map(dishRows.map((d) => [d.id, d]));

    return {
      cart,
      restaurant,
      items: items
        .map((item) => {
          const dish = dishMap.get(item.dishId);
          return dish ? { ...item, dish } : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    };
  }

  async upsertCartItem(
    input: Parameters<CommerceStore["upsertCartItem"]>[0]
  ): Promise<CartWithDetails> {
    const db = getDb();
    const now = new Date();
    let [cart] = await db
      .select()
      .from(carts)
      .where(eq(carts.userId, input.userId))
      .limit(1);

    if (!cart) {
      [cart] = await db
        .insert(carts)
        .values({
          userId: input.userId,
          restaurantId: input.restaurantId,
          updatedAt: now,
        })
        .returning();
    } else if (cart.restaurantId !== input.restaurantId) {
      if (!input.clearExisting) {
        throw new Error("CART_RESTAURANT_CONFLICT");
      }
      await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      [cart] = await db
        .update(carts)
        .set({ restaurantId: input.restaurantId, updatedAt: now })
        .where(eq(carts.id, cart.id))
        .returning();
    } else {
      await db.update(carts).set({ updatedAt: now }).where(eq(carts.id, cart.id));
    }

    await db
      .insert(cartItems)
      .values({
        cartId: cart.id,
        dishId: input.dishId,
        quantity: input.quantity,
        unitPriceInr: input.unitPriceInr,
      })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.dishId],
        set: {
          quantity: sql`${cartItems.quantity} + ${input.quantity}`,
          unitPriceInr: input.unitPriceInr,
        },
      });

    const details = await this.getCartWithDetails(input.userId);
    if (!details) throw new Error("Failed to load cart after upsert");
    return details;
  }

  async updateCartItemQuantity(
    userId: string,
    dishId: string,
    quantity: number
  ): Promise<CartWithDetails | null> {
    const db = getDb();
    const [cart] = await db
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    if (!cart) return null;

    if (quantity <= 0) {
      return this.deleteCartItem(userId, dishId);
    }

    const updated = await db
      .update(cartItems)
      .set({ quantity })
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)))
      .returning();

    if (updated.length === 0) return null;
    await db
      .update(carts)
      .set({ updatedAt: new Date() })
      .where(eq(carts.id, cart.id));

    return this.getCartWithDetails(userId);
  }

  async replaceCartItem(input: {
    userId: string;
    dishId: string;
    replacementDishId: string;
    quantity: number;
    unitPriceInr: number;
  }): Promise<CartWithDetails | null> {
    const db = getDb();
    const now = new Date();
    const replaced = await db.transaction(async (tx) => {
      const [cart] = await tx
        .select()
        .from(carts)
        .where(eq(carts.userId, input.userId))
        .limit(1);
      if (!cart) return false;

      const [current] = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dishId)))
        .limit(1);
      if (!current) return false;

      const removed = await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dishId)))
        .returning({ id: cartItems.id });
      if (removed.length === 0) return false;
      await tx
        .insert(cartItems)
        .values({
          cartId: cart.id,
          dishId: input.replacementDishId,
          quantity: input.quantity,
          unitPriceInr: input.unitPriceInr,
        })
        .onConflictDoUpdate({
          target: [cartItems.cartId, cartItems.dishId],
          set: {
            quantity: sql`${cartItems.quantity} + ${input.quantity}`,
            unitPriceInr: input.unitPriceInr,
          },
        });
      await tx.update(carts).set({ updatedAt: now }).where(eq(carts.id, cart.id));
      return true;
    });

    return replaced ? this.getCartWithDetails(input.userId) : null;
  }

  async deleteCartItem(
    userId: string,
    dishId: string
  ): Promise<CartWithDetails | null> {
    const db = getDb();
    const [cart] = await db
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    if (!cart) return null;

    await db
      .delete(cartItems)
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)));

    const remaining = await db
      .select()
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id));
    if (remaining.length === 0) {
      await db.delete(carts).where(eq(carts.id, cart.id));
      return null;
    }

    await db
      .update(carts)
      .set({ updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
    return this.getCartWithDetails(userId);
  }

  async clearCart(userId: string): Promise<void> {
    const db = getDb();
    await db.delete(carts).where(eq(carts.userId, userId));
  }

  async createOrderConfirmation(
    input: Parameters<CommerceStore["createOrderConfirmation"]>[0]
  ): Promise<OrderConfirmationRecord> {
    const db = getDb();
    const [row] = await db.insert(orderConfirmations).values(input).returning();
    return row;
  }

  async getOrderConfirmationById(
    id: string,
    userId: string
  ): Promise<OrderConfirmationRecord | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(orderConfirmations)
      .where(
        and(
          eq(orderConfirmations.id, id),
          eq(orderConfirmations.userId, userId)
        )
      )
      .limit(1);
    return row ?? null;
  }

  async markConfirmationUsed(
    id: string,
    userId: string,
    usedAt: Date
  ): Promise<boolean> {
    const db = getDb();
    const updated = await db
      .update(orderConfirmations)
      .set({ usedAt })
      .where(
        and(
          eq(orderConfirmations.id, id),
          eq(orderConfirmations.userId, userId),
          isNull(orderConfirmations.usedAt)
        )
      )
      .returning();
    return updated.length > 0;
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
    const db = getDb();
    return db.transaction(async (tx) => {
      const consumed = await tx
        .update(orderConfirmations)
        .set({ usedAt: input.now })
        .where(
          and(
            eq(orderConfirmations.id, input.confirmationId),
            eq(orderConfirmations.userId, input.userId),
            isNull(orderConfirmations.usedAt)
          )
        )
        .returning();
      if (consumed.length === 0) {
        const [confirmation] = await tx
          .select({ usedAt: orderConfirmations.usedAt })
          .from(orderConfirmations)
          .where(
            and(
              eq(orderConfirmations.id, input.confirmationId),
              eq(orderConfirmations.userId, input.userId)
            )
          )
          .limit(1);
        if (!confirmation) throw new Error("CONFIRMATION_NOT_FOUND");
        throw new Error("CONFIRMATION_ALREADY_USED");
      }

      const [order] = await tx
        .insert(orders)
        .values({
          userId: input.userId,
          restaurantId: input.restaurantId,
          status: "PLACED",
          totalInr: input.totalInr,
          etaMins: input.etaMins,
          itemsJson: input.itemsJson,
          confirmationId: input.confirmationId,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .returning();

      const [event] = await tx
        .insert(orderEvents)
        .values({
          orderId: order.id,
          status: "PLACED",
          note: "Order placed and confirmed.",
          createdAt: input.now,
        })
        .returning();

      await tx.delete(carts).where(eq(carts.userId, input.userId));
      await tx
        .update(groupOrders)
        .set({ status: "ORDERED" })
        .where(
          and(
            eq(groupOrders.hostUserId, input.userId),
            eq(groupOrders.restaurantId, input.restaurantId),
            eq(groupOrders.status, "LOCKED")
          )
        );
      return { order, event };
    });
  }

  async listOrdersByUser(userId: string): Promise<OrderRecord[]> {
    const db = getDb();
    return db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt));
  }

  async getOrderById(id: string, userId: string): Promise<OrderRecord | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async getOrderEvents(
    orderId: string,
    userId: string
  ): Promise<OrderEventRecord[]> {
    const db = getDb();
    return db
      .select({
        id: orderEvents.id,
        orderId: orderEvents.orderId,
        status: orderEvents.status,
        note: orderEvents.note,
        createdAt: orderEvents.createdAt,
      })
      .from(orderEvents)
      .innerJoin(orders, eq(orderEvents.orderId, orders.id))
      .where(and(eq(orderEvents.orderId, orderId), eq(orders.userId, userId)))
      .orderBy(asc(orderEvents.createdAt));
  }

  async transitionOrderStatus(input: {
    orderId: string;
    userId?: string;
    nextStatus: OrderStatus;
    note: string;
    allowedFrom?: readonly OrderStatus[];
    now?: Date;
  }): Promise<{ order: OrderRecord; event: OrderEventRecord } | null> {
    const db = getDb();
    const now = input.now ?? new Date();
    return db.transaction(async (tx) => {
      const conditions = [eq(orders.id, input.orderId)];
      if (input.userId) conditions.push(eq(orders.userId, input.userId));
      if (input.allowedFrom && input.allowedFrom.length > 0) {
        conditions.push(inArray(orders.status, [...input.allowedFrom]));
      }
      const [order] = await tx
        .update(orders)
        .set({ status: input.nextStatus, updatedAt: now })
        .where(and(...conditions))
        .returning();
      if (!order) return null;

      const [event] = await tx
        .insert(orderEvents)
        .values({
          orderId: order.id,
          status: input.nextStatus,
          note: input.note,
          createdAt: now,
        })
        .returning();

      return { order, event };
    });
  }

  async listActiveOrders(): Promise<OrderRecord[]> {
    const db = getDb();
    return db
      .select()
      .from(orders)
      .where(
        inArray(orders.status, [
          "PLACED",
          "ACCEPTED",
          "PREPARING",
          "OUT_FOR_DELIVERY",
        ])
      );
  }

  async createGroupOrder(
    input: Parameters<CommerceStore["createGroupOrder"]>[0]
  ): Promise<GroupOrderRecord> {
    const db = getDb();
    const [row] = await db.insert(groupOrders).values(input).returning();
    return row;
  }

  async getGroupOrderByCode(
    shareCode: string
  ): Promise<GroupOrderRecord | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.shareCode, shareCode))
      .limit(1);
    return row ?? null;
  }

  async listGroupOrderItems(
    groupOrderId: string
  ): Promise<GroupOrderItemRecord[]> {
    const db = getDb();
    return db
      .select()
      .from(groupOrderItems)
      .where(eq(groupOrderItems.groupOrderId, groupOrderId))
      .orderBy(asc(groupOrderItems.id));
  }

  async createGroupOrderItem(
    input: Parameters<CommerceStore["createGroupOrderItem"]>[0]
  ): Promise<GroupOrderItemRecord> {
    const db = getDb();
    return db.transaction(async (tx) => {
      const [group] = await tx
        .select()
        .from(groupOrders)
        .where(eq(groupOrders.id, input.groupOrderId))
        .limit(1)
        .for("update");
      if (
        !group ||
        group.status !== "OPEN" ||
        group.expiresAt.getTime() <= Date.now()
      ) {
        throw new Error("GROUP_ORDER_NOT_OPEN");
      }
      const [row] = await tx
        .insert(groupOrderItems)
        .values(input)
        .returning();
      return row;
    });
  }

  async transitionGroupOrderStatus(
    id: string,
    from: GroupOrderStatus,
    to: GroupOrderStatus
  ): Promise<boolean> {
    const db = getDb();
    const rows = await db
      .update(groupOrders)
      .set({ status: to })
      .where(and(eq(groupOrders.id, id), eq(groupOrders.status, from)))
      .returning({ id: groupOrders.id });
    return rows.length > 0;
  }

  async mergeGroupOrderToCart(input: {
    hostUserId: string;
    groupOrderId: string;
    restaurantId: string;
    expectedItemCount: number;
    items: Array<{ dishId: string; quantity: number; unitPriceInr: number }>;
  }): Promise<boolean> {
    const db = getDb();
    return db.transaction(async (tx) => {
      const now = new Date();
      const locked = await tx
        .update(groupOrders)
        .set({ status: "LOCKED" })
        .where(
          and(
            eq(groupOrders.id, input.groupOrderId),
            eq(groupOrders.hostUserId, input.hostUserId),
            eq(groupOrders.restaurantId, input.restaurantId),
            eq(groupOrders.status, "OPEN"),
            gt(groupOrders.expiresAt, now)
          )
        )
        .returning({ id: groupOrders.id });
      if (locked.length === 0) return false;
        const actualItems = await tx
          .select({ id: groupOrderItems.id })
          .from(groupOrderItems)
          .where(eq(groupOrderItems.groupOrderId, input.groupOrderId));
        if (actualItems.length !== input.expectedItemCount) {
          throw new Error("GROUP_ORDER_CHANGED");
        }

      let [cart] = await tx
        .select()
        .from(carts)
        .where(eq(carts.userId, input.hostUserId))
        .limit(1)
        .for("update");
      if (cart && cart.restaurantId !== input.restaurantId) {
        throw new Error("CART_RESTAURANT_CONFLICT");
      }
      if (!cart) {
        [cart] = await tx
          .insert(carts)
          .values({
            userId: input.hostUserId,
            restaurantId: input.restaurantId,
            updatedAt: now,
          })
          .returning();
      }

      for (const item of input.items) {
        await tx
          .insert(cartItems)
          .values({
            cartId: cart.id,
            dishId: item.dishId,
            quantity: item.quantity,
            unitPriceInr: item.unitPriceInr,
          })
          .onConflictDoUpdate({
            target: [cartItems.cartId, cartItems.dishId],
            set: {
              quantity: sql`${cartItems.quantity} + ${item.quantity}`,
              unitPriceInr: item.unitPriceInr,
            },
          });
      }
      await tx.update(carts).set({ updatedAt: now }).where(eq(carts.id, cart.id));
      return true;
    });
  }

  async markMergedGroupOrdersOrdered(
    hostUserId: string,
    restaurantId: string
  ): Promise<void> {
    const db = getDb();
    await db
      .update(groupOrders)
      .set({ status: "ORDERED" })
      .where(
        and(
          eq(groupOrders.hostUserId, hostUserId),
          eq(groupOrders.restaurantId, restaurantId),
          eq(groupOrders.status, "LOCKED")
        )
      );
  }
}
