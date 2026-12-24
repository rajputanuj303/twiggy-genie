export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const KNOWN_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;
export type KnownAllergen = (typeof KNOWN_ALLERGENS)[number];

export const DISH_VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type DishVegType = (typeof DISH_VEG_TYPES)[number];

export interface PromptInjectionScanResult {
  raw: string;
  sanitized: string;
  flagged: boolean;
  flags: string[];
}

export interface SanitizedUntrustedTextResult {
  rawText: string;
  sanitizedText: string;
  hadInjection: boolean;
  flags: string[];
}

export type GuardrailViolationCode =
  | "DIET_VIOLATION"
  | "ALLERGEN_CONFLICT"
  | "RESTAURANT_CLOSED"
  | "DISH_UNAVAILABLE"
  | "HIGH_VALUE_ACK_REQUIRED"
  | "PROMPT_INJECTION_DETECTED";

export interface GuardrailViolation {
  code: GuardrailViolationCode;
  message: string;
  dishId?: string;
  dishName?: string;
  restaurantId?: string;
  diet?: Diet;
  allergen?: string;
  matchedTerm?: string;
  source?: "allergen_tag" | "dish_text" | "dietary_flag";
  subtotalInr?: number;
  thresholdInr?: number;
}

export interface AllergenViolation extends GuardrailViolation {
  code: "ALLERGEN_CONFLICT";
  allergen: string;
  matchedTerm: string;
  source: "allergen_tag" | "dish_text" | "dietary_flag";
}

export interface HighValueGuardrailResult {
  subtotalInr: number;
  thresholdInr: number;
  highValueAckRequired: boolean;
  violation?: GuardrailViolation;
}

export interface OrderItemSnapshot {
  dishId: string;
  name: string;
  quantity: number;
  unitPriceInr: number;
  lineTotalInr: number;
  allergens: string[];
  isVeg: boolean;
  isJain: boolean;
  isEgg: boolean;
}
