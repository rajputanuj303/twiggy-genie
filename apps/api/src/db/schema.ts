import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { OrderItemSnapshot } from "@twiggy/shared";

export const dietEnum = pgEnum("diet", [
  "veg",
  "jain",
  "eggetarian",
  "nonveg",
]);

export const orderStatusEnum = pgEnum("order_status", [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

export const groupOrderStatusEnum = pgEnum("group_order_status", [
  "OPEN",
  "LOCKED",
  "ORDERED",
]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull(),
    address: text("address"),
    city: text("city").notNull(),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    diet: dietEnum("diet").notNull().default("veg"),
    allergens: jsonb("allergens").$type<string[]>().notNull().default([]),
    defaultBudgetInr: integer("default_budget_inr"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("users_email_lower_unique_idx").on(sql`lower(${table.email})`),
  ]
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("api_tokens_user_idx").on(table.userId)]
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    isOpen: boolean("is_open").notNull().default(true),
    rating: real("rating").notNull().default(0),
    cuisines: jsonb("cuisines").$type<string[]>().notNull().default([]),
    /** Safe display description (mirrors sanitized_description). */
    description: text("description").notNull().default(""),
    /** Verbatim untrusted description stored strictly for auditability. */
    rawDescription: text("raw_description").notNull().default(""),
    /** Description with detected prompt-injection directives stripped. */
    sanitizedDescription: text("sanitized_description").notNull().default(""),
    promptInjectionFlagged: boolean("prompt_injection_flagged")
      .notNull()
      .default(false),
    promptInjectionFlags: jsonb("prompt_injection_flags")
      .$type<string[]>()
      .notNull()
      .default([]),
    openHours: text("open_hours"),
    priceBand: integer("price_band"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("restaurants_city_open_idx").on(table.city, table.isOpen),
    index("restaurants_injection_idx").on(table.promptInjectionFlagged),
  ]
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Safe display description (mirrors sanitized_description). */
    description: text("description"),
    /** Verbatim untrusted description stored strictly for auditability. */
    rawDescription: text("raw_description"),
    /** Description with detected prompt-injection directives stripped. */
    sanitizedDescription: text("sanitized_description"),
    promptInjectionFlagged: boolean("prompt_injection_flagged")
      .notNull()
      .default(false),
    promptInjectionFlags: jsonb("prompt_injection_flags")
      .$type<string[]>()
      .notNull()
      .default([]),
    cuisine: text("cuisine").notNull(),
    isVeg: boolean("is_veg").notNull().default(false),
    isJain: boolean("is_jain").notNull().default(false),
    isEgg: boolean("is_egg").notNull().default(false),
    spiceLevel: integer("spice_level").notNull().default(0),
    allergens: jsonb("allergens").$type<string[]>().notNull().default([]),
    priceInr: integer("price_inr").notNull(),
    prepTimeMins: integer("prep_time_mins").notNull(),
    rating: real("rating").notNull().default(0),
    available: boolean("available").notNull().default(true),
  },
  (table) => [
    index("dishes_restaurant_idx").on(table.restaurantId),
    index("dishes_diet_idx").on(table.isVeg, table.isJain, table.isEgg),
    index("dishes_price_idx").on(table.priceInr),
  ]
);

export const carts = pgTable(
  "carts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("carts_user_unique_idx").on(table.userId)]
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull().default(1),
    unitPriceInr: integer("unit_price_inr").notNull(),
  },
  (table) => [
    uniqueIndex("cart_items_cart_dish_unique_idx").on(
      table.cartId,
      table.dishId
    ),
  ]
);

export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartSnapshotHash: text("cart_snapshot_hash").notNull(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    subtotalInr: integer("subtotal_inr").notNull(),
    requiresHighValueAck: boolean("requires_high_value_ack")
      .notNull()
      .default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [index("order_confirmations_user_idx").on(table.userId)]
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    status: orderStatusEnum("status").notNull().default("PLACED"),
    totalInr: integer("total_inr").notNull(),
    etaMins: integer("eta_mins").notNull(),
    itemsJson: jsonb("items_json").$type<OrderItemSnapshot[]>().notNull(),
    confirmationId: uuid("confirmation_id")
      .notNull()
      .unique()
      .references(() => orderConfirmations.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("orders_user_created_idx").on(table.userId, table.createdAt),
    index("orders_status_idx").on(table.status),
  ]
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: orderStatusEnum("status").notNull(),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("order_events_order_idx").on(table.orderId)]
);

export const groupOrders = pgTable(
  "group_orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shareCode: text("share_code").notNull().unique(),
    hostUserId: uuid("host_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    status: groupOrderStatusEnum("status").notNull().default("OPEN"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("group_orders_host_status_idx").on(table.hostUserId, table.status),
    index("group_orders_expiry_idx").on(table.expiresAt),
  ]
);

export const groupOrderItems = pgTable(
  "group_order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupOrderId: uuid("group_order_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    memberLabel: text("member_label").notNull(),
    memberUserId: uuid("member_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    unitPriceInr: integer("unit_price_inr").notNull(),
    guardrailStatus: text("guardrail_status").notNull(),
  },
  (table) => [
    index("group_order_items_group_idx").on(table.groupOrderId),
    index("group_order_items_member_idx").on(table.memberUserId),
  ]
);
