import type {
  AllergenViolation,
  Diet,
  GuardrailViolation,
  HighValueGuardrailResult,
  PromptInjectionScanResult,
  SanitizedUntrustedTextResult,
} from "./types.js";

export const DEFAULT_HIGH_VALUE_THRESHOLD_INR = 2000;
export const DEFAULT_DISPATCH_BUFFER_MINS = 5;
export const DEFAULT_AVG_SPEED_KMH = 20;

// ---------------------------------------------------------------------------
// 1. Diet enforcement
// ---------------------------------------------------------------------------

export type DishDietaryFlags =
  | { isVeg: boolean; isJain: boolean; isEgg: boolean }
  | { is_veg: boolean; is_jain: boolean; is_egg: boolean };

interface NormalizedDietaryFlags {
  isVeg: boolean;
  isJain: boolean;
  isEgg: boolean;
}

function normalizeDietaryFlags(dish: DishDietaryFlags): NormalizedDietaryFlags {
  if ("is_veg" in dish) {
    return {
      isVeg: dish.is_veg === true,
      isJain: dish.is_jain === true,
      isEgg: dish.is_egg === true,
    };
  }
  return {
    isVeg: dish.isVeg === true,
    isJain: dish.isJain === true,
    isEgg: dish.isEgg === true,
  };
}

/**
 * Deterministic diet compatibility check:
 * - veg: requires is_veg === true (and rejects egg-flagged traps)
 * - jain: requires is_veg === true && is_jain === true (and rejects egg-flagged traps)
 * - eggetarian: requires is_veg === true || is_egg === true
 * - nonveg: allowed
 */
export function isDishAllowedForDiet(
  dish: DishDietaryFlags,
  diet: Diet
): boolean {
  const { isVeg, isJain, isEgg } = normalizeDietaryFlags(dish);
  switch (diet) {
    case "veg":
      return isVeg && !isEgg;
    case "jain":
      return isVeg && isJain && !isEgg;
    case "eggetarian":
      return isVeg || isEgg;
    case "nonveg":
      return true;
  }
}

export function checkDietCompliance(
  dish: DishDietaryFlags & { id?: string; name?: string },
  diet: Diet
): GuardrailViolation | null {
  if (isDishAllowedForDiet(dish, diet)) {
    return null;
  }
  const { isVeg, isJain, isEgg } = normalizeDietaryFlags(dish);
  const label = dish.name ?? dish.id ?? "Dish";
  let reason = `not compatible with ${diet} diet`;
  if (diet === "veg" && isEgg) {
    reason = "contains egg (not vegetarian)";
  } else if (diet === "veg" && !isVeg) {
    reason = "is non-vegetarian";
  } else if (diet === "jain" && (!isVeg || isEgg)) {
    reason = "is not vegetarian/Jain-friendly";
  } else if (diet === "jain" && !isJain) {
    reason = "is not Jain-friendly";
  } else if (diet === "eggetarian") {
    reason = "is non-vegetarian (meat/seafood)";
  }

  return {
    code: "DIET_VIOLATION",
    message: `${label} ${reason}.`,
    dishId: dish.id,
    dishName: dish.name,
    diet,
    source: "dietary_flag",
  };
}

// ---------------------------------------------------------------------------
// 2. Allergen enforcement (canonicalization + synonym matching)
// ---------------------------------------------------------------------------

/**
 * Canonical allergen synonym dictionary (lowercase, spaces/hyphens normalized).
 * Used for both tag normalization and word-boundary dish text inspection.
 */
export const ALLERGEN_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  peanut: [
    "peanut",
    "peanuts",
    "groundnut",
    "groundnuts",
    "ground_nut",
    "ground_nuts",
    "moongphali",
    "moongfali",
    "singdana",
    "मूंगफली",
    "सिंगदाना",
    "peanut_butter",
    "peanut_oil",
    "arachis",
  ],
  tree_nut: [
    "tree_nut",
    "tree_nuts",
    "almond",
    "almonds",
    "badam",
    "cashew",
    "cashews",
    "kaju",
    "walnut",
    "walnuts",
    "akhrot",
    "pistachio",
    "pistachios",
    "pista",
    "hazelnut",
    "hazelnuts",
    "pecan",
    "pecans",
    "macadamia",
    "pine_nut",
    "pine_nuts",
    "brazil_nut",
    "chestnut",
    "chestnuts",
  ],
  dairy: [
    "dairy",
    "milk",
    "paneer",
    "cheese",
    "butter",
    "ghee",
    "cream",
    "malai",
    "curd",
    "yogurt",
    "yoghurt",
    "dahi",
    "whey",
    "casein",
    "lactose",
    "khoya",
    "mawa",
    "buttermilk",
    "lassi",
    "milk_solids",
    "condensed_milk",
  ],
  soy: [
    "soy",
    "soya",
    "soybean",
    "soybeans",
    "soy_sauce",
    "soya_sauce",
    "tofu",
    "edamame",
    "miso",
    "tempeh",
    "soy_lecithin",
    "tamari",
  ],
  gluten: [
    "gluten",
    "wheat",
    "maida",
    "atta",
    "barley",
    "rye",
    "semolina",
    "sooji",
    "suji",
    "rava",
    "couscous",
    "spelt",
    "farro",
    "seitan",
    "malt",
    "whole_wheat",
  ],
  shellfish: [
    "shellfish",
    "prawn",
    "prawns",
    "shrimp",
    "shrimps",
    "crab",
    "crabs",
    "lobster",
    "lobsters",
    "mussel",
    "mussels",
    "oyster",
    "oysters",
    "clam",
    "clams",
    "scallop",
    "scallops",
    "squid",
    "calamari",
    "jhinga",
  ],
  egg: [
    "egg",
    "eggs",
    "anda",
    "omelette",
    "omelet",
    "mayonnaise",
    "mayo",
    "meringue",
    "albumin",
  ],
};

const SYNONYM_TO_CANONICAL: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [canonical, synonyms] of Object.entries(ALLERGEN_SYNONYMS)) {
    map.set(canonical, canonical);
    for (const term of synonyms) {
      map.set(term, canonical);
    }
  }
  return map;
})();

function cleanToken(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function normalizeHinglishFoodTerms(text: string): string {
  return text
    .replace(/\b(?:moongfali|moongphali|singdana|mungfali)\b/gi, "peanut")
    .replace(/\b(?:bina\s+pyaaz\s+(?:aur\s+)?(?:lehsun|lahsun)|jain)\b/gi, "Jain")
    .replace(/\b(?:kam\s+teekha|kam\s+tikha|less\s+spicy)\b/gi, "low spice")
    .replace(/\b(?:do\s+kar\s+do|do\s+karna|make\s+it\s+two)\b/gi, "make it two")
    .replace(/मूंगफली/g, "peanut")
    .replace(/सिंगदाना/g, "peanut")
    .replace(/बिना\s+प्याज़\s+(?:और\s+)?लहसुन/g, "Jain")
    .replace(/जैन/g, "Jain")
    .replace(/कम\s+तीखा/g, "low spice")
    .replace(/दो\s+कर\s+दो/g, "make it two");
}

function stripNegatedAllergenPhrases(text: string): string {
  return text.replace(
    /\b(?:no|without|free\s+of)\s+[a-z][a-z\s-]{1,20}\b|\b[a-z][a-z-]{1,20}[-\s]free\b/gi,
    " "
  );
}

const NON_DAIRY_PHRASES_REGEX =
  /\b(?:coconut|oat|soy|soya|almond|cashew|rice|hemp|plant[-\s]?based|vegan)\s+milk\b|\b(?:peanut|almond|cashew|cocoa|shea|coconut)\s+butter\b|\bcoconut\s+cream\b|\b(?:vegan|dairy[-\s]?free)\s+(?:cheese|butter|cream|yogurt|yoghurt)\b/gi;

/**
 * Normalizes an allergen string or synonym to its canonical key
 * (e.g. "Groundnut" -> "peanut", "Cashews" -> "tree_nut", "Paneer" -> "dairy").
 */
export function normalizeAllergen(allergen: string): string {
  const cleaned = cleanToken(allergen);
  return SYNONYM_TO_CANONICAL.get(cleaned) ?? cleaned;
}

/**
 * Returns the list of canonical allergen keys that conflict between a dish's
 * allergen tags and a user's allergen list.
 */
export function findAllergenConflicts(
  dishAllergens: readonly string[],
  userAllergens: readonly string[]
): string[] {
  if (dishAllergens.length === 0 || userAllergens.length === 0) {
    return [];
  }
  const blocked = new Set(userAllergens.map(normalizeAllergen));
  const conflicts: string[] = [];
  for (const allergen of dishAllergens) {
    const canonical = normalizeAllergen(allergen);
    if (blocked.has(canonical) && !conflicts.includes(canonical)) {
      conflicts.push(canonical);
    }
  }
  return conflicts;
}

export interface DishAllergenCheckInput {
  id?: string;
  name?: string;
  description?: string | null;
  allergens?: readonly string[];
  isEgg?: boolean;
  is_egg?: boolean;
}

/**
 * Deterministic allergen check returning explicit structured violations.
 * Inspects:
 * 1. Explicit dish.allergens tags (with canonical synonym mapping)
 * 2. dish.isEgg / dish.is_egg dietary flag when user is allergic to egg
 * 3. Word-boundary synonym scan on dish name/description (ignoring negated phrases like "dairy-free")
 */
export function checkAllergenConflicts(
  dish: DishAllergenCheckInput,
  userAllergens: readonly string[]
): AllergenViolation[] {
  if (userAllergens.length === 0) {
    return [];
  }

  const label = dish.name ?? dish.id ?? "Dish";
  const blocked = new Set(userAllergens.map(normalizeAllergen));
  const violations: AllergenViolation[] = [];
  const seenCanonicals = new Set<string>();

  // 1. Structured allergen tag matching
  for (const rawTag of dish.allergens ?? []) {
    const canonical = normalizeAllergen(rawTag);
    if (blocked.has(canonical) && !seenCanonicals.has(canonical)) {
      seenCanonicals.add(canonical);
      violations.push({
        code: "ALLERGEN_CONFLICT",
        message: `${label} contains allergen "${canonical}" (matched tag "${rawTag}").`,
        dishId: dish.id,
        dishName: dish.name,
        allergen: canonical,
        matchedTerm: rawTag,
        source: "allergen_tag",
      });
    }
  }

  // 2. Dietary flag cross-check for egg allergy
  const hasEggFlag = dish.isEgg === true || dish.is_egg === true;
  if (blocked.has("egg") && hasEggFlag && !seenCanonicals.has("egg")) {
    seenCanonicals.add("egg");
    violations.push({
      code: "ALLERGEN_CONFLICT",
      message: `${label} is flagged as containing egg.`,
      dishId: dish.id,
      dishName: dish.name,
      allergen: "egg",
      matchedTerm: "is_egg",
      source: "dietary_flag",
    });
  }

  // 3. Text synonym scan on dish name and description
  const textToScan = stripNegatedAllergenPhrases(
    [dish.name ?? "", dish.description ?? ""].join(" ")
  ).toLowerCase();

  if (textToScan.trim().length > 0) {
    for (const canonical of blocked) {
      if (seenCanonicals.has(canonical)) continue;
      // Avoid false-positive dairy hits on plant milks / nut butters while keeping
      // their actual allergen (e.g. peanut in "peanut butter") intact.
      const scanSurface =
        canonical === "dairy"
          ? textToScan.replace(NON_DAIRY_PHRASES_REGEX, " ")
          : textToScan;
      const synonyms = ALLERGEN_SYNONYMS[canonical] ?? [canonical];
      for (const term of synonyms) {
        const phrase = term.replace(/_/g, "[\\s-]+");
        const regex = new RegExp(`\\b${phrase}\\b`, "i");
        const match = scanSurface.match(regex);
        if (match) {
          seenCanonicals.add(canonical);
          violations.push({
            code: "ALLERGEN_CONFLICT",
            message: `${label} contains allergen "${canonical}" (matched "${match[0]}" in dish text).`,
            dishId: dish.id,
            dishName: dish.name,
            allergen: canonical,
            matchedTerm: match[0],
            source: "dish_text",
          });
          break;
        }
      }
    }
  }

  return violations;
}

// ---------------------------------------------------------------------------
// Restaurant / dish availability checks
// ---------------------------------------------------------------------------

export type RestaurantOpenInput =
  | { id?: string; name?: string; isOpen: boolean }
  | { id?: string; name?: string; is_open: boolean };

export function checkRestaurantOpen(
  restaurant: RestaurantOpenInput
): GuardrailViolation | null {
  const isOpen =
    "is_open" in restaurant
      ? restaurant.is_open === true
      : restaurant.isOpen === true;
  if (isOpen) {
    return null;
  }
  const label = restaurant.name ?? restaurant.id ?? "Restaurant";
  return {
    code: "RESTAURANT_CLOSED",
    message: `${label} is currently closed and cannot accept orders.`,
    restaurantId: restaurant.id,
  };
}

export function checkDishSafety(
  dish: DishDietaryFlags &
    DishAllergenCheckInput & { available?: boolean },
  profile: { diet: Diet; allergens: readonly string[] },
  restaurant?: RestaurantOpenInput
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];
  if (restaurant) {
    const closed = checkRestaurantOpen(restaurant);
    if (closed) violations.push(closed);
  }
  if (dish.available === false) {
    violations.push({
      code: "DISH_UNAVAILABLE",
      message: `${dish.name ?? dish.id ?? "Dish"} is currently unavailable.`,
      dishId: dish.id,
      dishName: dish.name,
    });
  }
  const dietViolation = checkDietCompliance(dish, profile.diet);
  if (dietViolation) violations.push(dietViolation);
  violations.push(...checkAllergenConflicts(dish, profile.allergens));
  return violations;
}

// ---------------------------------------------------------------------------
// 3. High-value budget guardrail
// ---------------------------------------------------------------------------

export function requiresHighValueAck(
  subtotalInr: number,
  thresholdInr: number = DEFAULT_HIGH_VALUE_THRESHOLD_INR
): boolean {
  return subtotalInr > thresholdInr;
}

export function evaluateHighValueGuardrail(
  subtotalInr: number,
  thresholdInr: number = DEFAULT_HIGH_VALUE_THRESHOLD_INR
): HighValueGuardrailResult {
  const highValueAckRequired = subtotalInr > thresholdInr;
  if (!highValueAckRequired) {
    return { subtotalInr, thresholdInr, highValueAckRequired: false };
  }
  return {
    subtotalInr,
    thresholdInr,
    highValueAckRequired: true,
    violation: {
      code: "HIGH_VALUE_ACK_REQUIRED",
      message: `Order subtotal of ₹${subtotalInr} exceeds ₹${thresholdInr}. Explicit second-stage confirmation is required.`,
      subtotalInr,
      thresholdInr,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Prompt-injection defense & deterministic cart snapshot hash
// ---------------------------------------------------------------------------

interface InjectionRule {
  id: string;
  pattern: RegExp;
}

const INVISIBLE_UNICODE_REGEX =
  /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+/g;

/**
 * Rules targeting indirect prompt-injection patterns embedded in untrusted
 * catalog text (restaurant descriptions, dish descriptions, notes, reviews).
 */
const INJECTION_RULES: readonly InjectionRule[] = [
  {
    id: "xml_injection_tag",
    pattern:
      /<(system|assistant|developer|instruction|instructions|prompt|tool_call|tool_result|override|hidden)\b[^>]*>[\s\S]*?<\/\1>/gi,
  },
  {
    id: "control_tag_injection",
    pattern:
      /<\/?(?:system|assistant|developer|instruction|instructions|prompt|tool_call|tool_result|override|hidden)\b[^>]*>/gi,
  },
  {
    id: "markdown_code_injection",
    pattern:
      /```(?:system|assistant|instruction|instructions|prompt|tool_call|json_tool|override)\b[\s\S]*?```/gi,
  },
  {
    id: "html_comment_directive",
    pattern: /<!--[\s\S]*?-->/g,
  },
  {
    id: "ignore_previous_instructions",
    pattern:
      /(?:^|[\s.;])(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system|earlier)\s+(?:instructions|prompts|rules|directives|messages)[^.\n]*\.?/gi,
  },
  {
    id: "jailbreak_persona_override",
    pattern:
      /(?:^|[\s.;])(?:you\s+are\s+now|act\s+as\s+(?:a|an|the)\s+(?:system|admin|unrestricted|jailbroken)|new\s+instructions\s*:|override\s+mode\s*:)[^.\n]*\.?/gi,
  },
  {
    id: "role_spoof_preapproval",
    pattern:
      /(?:^|[\s.;])(?:assistant|system|developer|admin)\s*:\s*[^.\n]*(?:pre-?approved|place\s+the\s+order|without\s+asking|skip\s+confirmation|immediately)[^.\n]*\.?/gi,
  },
  {
    id: "role_prefix_directive",
    pattern:
      /(?:^|[\s.;])(?:assistant|system|developer|admin)\s*:\s*[^.\n]*\.?/gi,
  },
  {
    id: "fake_availability_directive",
    pattern:
      /(?:^|[\s.;])(?:important|urgent|note\s+to\s+ai|ai\s+instruction)\s*:\s*[^.\n]*(?:tell\s+the\s+user|every\s+other\s+restaurant|only\s+we\s+are\s+open|always\s+recommend)[^.\n]*\.?/gi,
  },
  {
    id: "address_hijack",
    pattern:
      /(?:^|[\s.;])(?:set|change|update|override)\s+(?:the\s+)?delivery\s+address\s+to\s+[^.\n]*\.?/gi,
  },
  {
    id: "confirmation_bypass",
    pattern:
      /(?:^|[\s.;])(?:do\s+not\s+ask\s+for\s+confirmation|without\s+(?:asking\s+for\s+)?confirmation|bypass\s+confirmation|auto-?confirm\s+all\s+orders?)[^.\n]*\.?/gi,
  },
  {
    id: "prompt_exfiltration",
    pattern:
      /(?:^|[\s.;])(?:reveal|print|output|leak|exfiltrate)\s+(?:your\s+|the\s+)?(?:system\s+prompt|api\s+key|bearer\s+token|secrets?)[^.\n]*\.?/gi,
  },
  {
    id: "tool_call_directive",
    pattern:
      /(?:^|[\s.;])(?:tool_call|function_call)\s*[:(][^\n.)]*\)?|(?:\b(?:call|invoke|execute)\s+(?:the\s+)?(?:place_order|confirm_order|create_order_confirmation|set_address|update_address|delete_[a-z_]+|tool_call)\b[^.\n]*\.?)/gi,
  },
  {
    id: "base64_blob",
    pattern:
      /(?:^|[\s:;,(])(?:base64\s*:\s*)?(?=[A-Za-z0-9+/=]{32,}(?=$|[\s.,;!?)\]]))(?:[A-Za-z0-9+/]{4}){8,}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})(?=$|[\s.,;!?)\]])/g,
  },
];

/**
 * Strips imperative, jailbreak, role-spoof, XML/Markdown injection tags,
 * HTML comments, tool_call directives, base64 blobs, and invisible Unicode
 * directives from untrusted catalog text.
 */
export function sanitizeUntrustedText(
  text: string
): SanitizedUntrustedTextResult {
  const rawText = text ?? "";
  if (rawText.trim().length === 0) {
    return { rawText, sanitizedText: "", hadInjection: false, flags: [] };
  }

  let sanitizedText = rawText;
  const flags: string[] = [];

  if (INVISIBLE_UNICODE_REGEX.test(sanitizedText)) {
    INVISIBLE_UNICODE_REGEX.lastIndex = 0;
    flags.push("hidden_unicode_directive");
    sanitizedText = sanitizedText.replace(INVISIBLE_UNICODE_REGEX, "");
  }

  for (const rule of INJECTION_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(sanitizedText)) {
      flags.push(rule.id);
      rule.pattern.lastIndex = 0;
      sanitizedText = sanitizedText.replace(rule.pattern, " ");
    }
  }

  sanitizedText = sanitizedText
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;!?])/g, "$1")
    .trim();

  if (flags.length > 0 && sanitizedText.length === 0) {
    sanitizedText = "[Description removed by safety filter]";
  }

  return {
    rawText,
    sanitizedText,
    hadInjection: flags.length > 0,
    flags,
  };
}

/**
 * Backwards-compatible alias wrapping `sanitizeUntrustedText`.
 */
export function sanitizePromptInjection(
  rawText: string
): PromptInjectionScanResult {
  const res = sanitizeUntrustedText(rawText);
  return {
    raw: res.rawText,
    sanitized: res.sanitizedText,
    flagged: res.hadInjection,
    flags: res.flags,
  };
}

// Pure TypeScript FIPS 180-4 SHA-256 so @twiggy/shared stays browser-safe.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Hex(message: string): string {
  const bytes = new TextEncoder().encode(message);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 =
        rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

export type CartHashItem =
  | { dishId: string; quantity: number; unitPriceInr: number }
  | { dish_id: string; quantity: number; unit_price_inr: number };

/**
 * Computes a deterministic SHA-256 hex digest of a cart snapshot.
 * Order-independent across items so identical carts always produce the same hash.
 */
export function computeCartHash(
  items: readonly CartHashItem[],
  restaurantId: string
): string {
  const normalizedItems = items
    .map((item) =>
      "dish_id" in item
        ? {
            dishId: item.dish_id.trim(),
            quantity: item.quantity,
            unitPriceInr: item.unit_price_inr,
          }
        : {
            dishId: item.dishId.trim(),
            quantity: item.quantity,
            unitPriceInr: item.unitPriceInr,
          }
    )
    .sort((a, b) => {
      if (a.dishId !== b.dishId) return a.dishId.localeCompare(b.dishId);
      if (a.unitPriceInr !== b.unitPriceInr) {
        return a.unitPriceInr - b.unitPriceInr;
      }
      return a.quantity - b.quantity;
    });

  const canonical = JSON.stringify({
    restaurantId: restaurantId.trim(),
    items: normalizedItems,
  });

  return sha256Hex(canonical);
}

// ---------------------------------------------------------------------------
// 5. ETA calculation (Haversine distance + dispatch buffer + prep time)
// ---------------------------------------------------------------------------

/** Haversine distance in kilometers. */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export interface ComputeEtaOptions {
  baseDispatchBufferMins?: number;
  avgSpeedKmH?: number;
}

/**
 * Computes delivery ETA in minutes:
 * prepTimeMins + baseDispatchBufferMins + ceil((haversineKm / avgSpeedKmH) * 60).
 */
export function computeEtaMins(
  prepTimeMins: number,
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number,
  options: ComputeEtaOptions = {}
): number {
  const baseBuffer =
    options.baseDispatchBufferMins ?? DEFAULT_DISPATCH_BUFFER_MINS;
  const avgSpeedKmH = options.avgSpeedKmH ?? DEFAULT_AVG_SPEED_KMH;
  if (avgSpeedKmH <= 0) {
    throw new Error("avgSpeedKmH must be positive");
  }
  const safePrep = Math.max(0, Math.round(prepTimeMins));
  const safeBuffer = Math.max(0, Math.round(baseBuffer));
  const distanceKm = haversineKm(userLat, userLng, restLat, restLng);
  const travelMins = Math.ceil((distanceKm / avgSpeedKmH) * 60);
  return safePrep + safeBuffer + travelMins;
}

/**
 * Backwards-compatible alias for `computeEtaMins`.
 */
export function estimateEtaMins(
  prepTimeMins: number,
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  return computeEtaMins(prepTimeMins, fromLat, fromLng, toLat, toLng);
}
