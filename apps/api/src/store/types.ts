import type { Diet, OrderItemSnapshot, OrderStatus } from "@twiggy/shared";

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  address: string | null;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  defaultBudgetInr: number | null;
  createdAt: Date;
}

export type PublicUser = Omit<UserRecord, "passwordHash">;

export function toPublicUser(user: UserRecord): PublicUser {
  const { passwordHash: _pw, ...rest } = user;
  return rest;
}

export interface ApiTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  label: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export interface RestaurantRecord {
  id: string;
  name: string;
  city: string;
  lat: number;
  lng: number;
  isOpen: boolean;
  rating: number;
  cuisines: string[];
  description: string;
  sanitizedDescription: string;
  promptInjectionFlagged: boolean;
  openHours: string | null;
  priceBand: number | null;
}

export interface DishRecord {
  id: string;
  restaurantId: string;
  name: string;
  description: string | null;
  sanitizedDescription: string | null;
  promptInjectionFlagged?: boolean;
  cuisine: string;
  isVeg: boolean;
  isJain: boolean;
  isEgg: boolean;
  spiceLevel: number;
  allergens: string[];
  priceInr: number;
  prepTimeMins: number;
  rating: number;
  available: boolean;
}

export interface CartRecord {
  id: string;
  userId: string;
  restaurantId: string;
  updatedAt: Date;
}

export interface CartItemRecord {
  id: string;
  cartId: string;
  dishId: string;
  quantity: number;
  unitPriceInr: number;
}

export interface CartWithDetails {
  cart: CartRecord;
  restaurant: RestaurantRecord;
  items: Array<CartItemRecord & { dish: DishRecord }>;
}

export interface OrderConfirmationRecord {
  id: string;
  userId: string;
  cartSnapshotHash: string;
  restaurantId: string;
  subtotalInr: number;
  requiresHighValueAck: boolean;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface OrderRecord {
  id: string;
  userId: string;
  restaurantId: string;
  status: OrderStatus;
  totalInr: number;
  etaMins: number;
  itemsJson: OrderItemSnapshot[];
  confirmationId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderEventRecord {
  id: string;
  orderId: string;
  status: OrderStatus;
  note: string;
  createdAt: Date;
}

export type GroupOrderStatus = "OPEN" | "LOCKED" | "ORDERED";

export interface GroupOrderRecord {
  id: string;
  shareCode: string;
  hostUserId: string;
  restaurantId: string;
  status: GroupOrderStatus;
  expiresAt: Date;
  createdAt: Date;
}

export interface GroupOrderItemRecord {
  id: string;
  groupOrderId: string;
  memberLabel: string;
  memberUserId: string | null;
  dishId: string;
  quantity: number;
  unitPriceInr: number;
  guardrailStatus: string;
}

export interface CommerceStore {
  // Users
  findUserById(id: string): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  createUser(input: {
    email: string;
    passwordHash: string;
    name: string;
    address: string | null;
    city: string;
    lat: number | null;
    lng: number | null;
    diet: Diet;
    allergens: string[];
    defaultBudgetInr: number | null;
  }): Promise<UserRecord>;
  updateUser(
    id: string,
    patch: Partial<{
      name: string;
      address: string | null;
      city: string;
      lat: number | null;
      lng: number | null;
      diet: Diet;
      allergens: string[];
      defaultBudgetInr: number | null;
    }>
  ): Promise<UserRecord | null>;

  // API Tokens
  createApiToken(input: {
    userId: string;
    tokenHash: string;
    label: string;
    expiresAt: Date | null;
  }): Promise<ApiTokenRecord>;
  findActiveApiToken(tokenHash: string): Promise<ApiTokenRecord | null>;

  // Catalog
  listRestaurants(): Promise<RestaurantRecord[]>;
  getRestaurantById(id: string): Promise<RestaurantRecord | null>;
  listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]>;
  listAllDishes(): Promise<DishRecord[]>;
  getDishById(id: string): Promise<DishRecord | null>;

  // Carts
  getCartWithDetails(userId: string): Promise<CartWithDetails | null>;
  upsertCartItem(input: {
    userId: string;
    restaurantId: string;
    dishId: string;
    quantity: number;
    unitPriceInr: number;
    clearExisting: boolean;
  }): Promise<CartWithDetails>;
  updateCartItemQuantity(
    userId: string,
    dishId: string,
    quantity: number
  ): Promise<CartWithDetails | null>;
  replaceCartItem(input: {
    userId: string;
    dishId: string;
    replacementDishId: string;
    quantity: number;
    unitPriceInr: number;
  }): Promise<CartWithDetails | null>;
  deleteCartItem(
    userId: string,
    dishId: string
  ): Promise<CartWithDetails | null>;
  clearCart(userId: string): Promise<void>;

  // Confirmations
  createOrderConfirmation(input: {
    userId: string;
    cartSnapshotHash: string;
    restaurantId: string;
    subtotalInr: number;
    requiresHighValueAck: boolean;
    expiresAt: Date;
  }): Promise<OrderConfirmationRecord>;
  getOrderConfirmationById(
    id: string,
    userId: string
  ): Promise<OrderConfirmationRecord | null>;
  markConfirmationUsed(
    id: string,
    userId: string,
    usedAt: Date
  ): Promise<boolean>;

  // Orders
  createOrderFromConfirmation(input: {
    userId: string;
    restaurantId: string;
    totalInr: number;
    etaMins: number;
    itemsJson: OrderItemSnapshot[];
    confirmationId: string;
    now: Date;
  }): Promise<{ order: OrderRecord; event: OrderEventRecord }>;
  listOrdersByUser(userId: string): Promise<OrderRecord[]>;
  getOrderById(id: string, userId: string): Promise<OrderRecord | null>;
  getOrderEvents(orderId: string, userId: string): Promise<OrderEventRecord[]>;
  transitionOrderStatus(input: {
    orderId: string;
    userId?: string;
    nextStatus: OrderStatus;
    note: string;
    allowedFrom?: readonly OrderStatus[];
    now?: Date;
  }): Promise<{ order: OrderRecord; event: OrderEventRecord } | null>;
  listActiveOrders(): Promise<OrderRecord[]>;

  // Shared group orders
  createGroupOrder(input: {
    shareCode: string;
    hostUserId: string;
    restaurantId: string;
    expiresAt: Date;
  }): Promise<GroupOrderRecord>;
  getGroupOrderByCode(shareCode: string): Promise<GroupOrderRecord | null>;
  listGroupOrderItems(groupOrderId: string): Promise<GroupOrderItemRecord[]>;
  createGroupOrderItem(input: {
    groupOrderId: string;
    memberLabel: string;
    memberUserId: string | null;
    dishId: string;
    quantity: number;
    unitPriceInr: number;
    guardrailStatus: string;
  }): Promise<GroupOrderItemRecord>;
  transitionGroupOrderStatus(
    id: string,
    from: GroupOrderStatus,
    to: GroupOrderStatus
  ): Promise<boolean>;
  mergeGroupOrderToCart(input: {
    hostUserId: string;
    groupOrderId: string;
    restaurantId: string;
    expectedItemCount: number;
    items: Array<{ dishId: string; quantity: number; unitPriceInr: number }>;
  }): Promise<boolean>;
  markMergedGroupOrdersOrdered(
    hostUserId: string,
    restaurantId: string
  ): Promise<void>;
}
