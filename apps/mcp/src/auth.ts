import type { NextFunction, Request, Response } from "express";
import { UserProfileSchema, type UserProfile } from "@twiggy/shared";

export type AuthenticatedUserProfile = UserProfile;

export interface AuthenticatedMcpContext {
  token: string;
  userId: string;
  profile: AuthenticatedUserProfile;
}

declare global {
  namespace Express {
    interface Request {
      mcpAuth?: AuthenticatedMcpContext;
    }
  }
}

export type TokenVerifier = (
  token: string
) => Promise<AuthenticatedUserProfile | null>;

/**
 * Default verifier: validates the bearer token (opaque api_token or JWT)
 * against the Twiggy Commerce API `/api/auth/profile` endpoint.
 */
export function createApiTokenVerifier(
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch
): TokenVerifier {
  const base = apiBaseUrl.replace(/\/+$/, "");
  return async (token: string): Promise<AuthenticatedUserProfile | null> => {
    try {
      const res = await fetchImpl(`${base}/api/auth/profile`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { user?: unknown };
      const profile = UserProfileSchema.safeParse(body.user);
      return profile.success ? profile.data : null;
    } catch (err) {
      console.error("[mcp-auth] Token verification error:", err);
      return null;
    }
  };
}

/**
 * Express middleware that requires `Authorization: Bearer <token>` on every
 * `/mcp` request, resolves the authenticated user profile, and attaches
 * `{ token, userId, profile }` to `req.mcpAuth`.
 */
export function createBearerAuthMiddleware(verifyToken: TokenVerifier) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res
        .status(401)
        .set("WWW-Authenticate", 'Bearer realm="twiggy-genie-mcp"')
        .json({
          error:
            "Missing or malformed Authorization header. Expected: Bearer <token>",
        });
      return;
    }

    const token = authHeader.slice("Bearer ".length).trim();
    if (!token) {
      res
        .status(401)
        .set("WWW-Authenticate", 'Bearer realm="twiggy-genie-mcp"')
        .json({ error: "Bearer token is empty" });
      return;
    }

    let profile: AuthenticatedUserProfile | null;
    try {
      profile = await verifyToken(token);
    } catch (err) {
      next(err);
      return;
    }
    if (!profile) {
      res
        .status(401)
        .set(
          "WWW-Authenticate",
          'Bearer realm="twiggy-genie-mcp", error="invalid_token"'
        )
        .json({ error: "Invalid, expired, or revoked bearer token" });
      return;
    }

    req.mcpAuth = {
      token,
      userId: profile.id,
      profile,
    };
    next();
  };
}
