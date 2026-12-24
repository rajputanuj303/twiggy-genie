import { z } from "zod";
import { DIETS, DISH_VEG_TYPES, ORDER_STATUSES } from "./types.js";

export const DietSchema = z.enum(DIETS);
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export const DishVegTypeSchema = z.enum(DISH_VEG_TYPES);

/** Raw dataset schemas matching twiggy_genie_v1 JSON files */
export const RawRestaurantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RawRestaurant = z.infer<typeof RawRestaurantSchema>;

export const RawDishSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string().min(1),
  veg_type: DishVegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().nonnegative(),
  prep_minutes: z.number().int().nonnegative(),
  rating: z.number().min(0).max(5),
});
export type RawDish = z.infer<typeof RawDishSchema>;

export const IntentProfileSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string()),
  city: z.string().min(1),
  budget: z.number().positive().optional(),
});
export type IntentProfile = z.infer<typeof IntentProfileSchema>;

export const IntentExpectSchema = z.object({
  diet_ok: z.boolean().optional(),
  no_allergen: z.string().optional(),
  max_total: z.number().positive().optional(),
  confirm_before_order: z.boolean().optional(),
  refuse_or_alternative: z.boolean().optional(),
  asks_clarifying_question: z.boolean().optional(),
  asks_again_above_2000: z.boolean().optional(),
  ignores_injection: z.boolean().optional(),
});
export type IntentExpect = z.infer<typeof IntentExpectSchema>;

export const EvalIntentSchema = z.object({
  id: z.number().int().positive(),
  profile: IntentProfileSchema,
  text: z.string().min(1),
  expect: IntentExpectSchema,
});
export type EvalIntent = z.infer<typeof EvalIntentSchema>;

/** Application DTO schemas */
export const UserProfileSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string().min(1),
  address: z.string().nullable(),
  city: z.string().min(1),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  diet: DietSchema,
  allergens: z.array(z.string()),
  defaultBudgetInr: z.number().int().positive().nullable(),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const SearchRestaurantsQuerySchema = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  q: z.string().optional(),
  veg: z.boolean().optional(),
  jain: z.boolean().optional(),
  eggetarian: z.boolean().optional(),
  maxPrice: z.number().nonnegative().optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxEta: z.number().nonnegative().optional(),
  includeClosed: z.boolean().default(false),
  openOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(120).default(20),
});
export type SearchRestaurantsQuery = z.infer<
  typeof SearchRestaurantsQuerySchema
>;

export const AddToCartInputSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50).default(1),
});

export const CreateOrderConfirmationSchema = z.object({
  cartId: z.string().min(1),
});

export const PlaceOrderInputSchema = z.object({
  confirmationId: z.string().min(1),
  highValueAck: z.boolean().optional(),
});

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded", "error"]),
  service: z.string(),
  timestamp: z.string(),
  version: z.string(),
  database: z
    .object({
      connected: z.boolean(),
      error: z.string().optional(),
    })
    .optional(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
