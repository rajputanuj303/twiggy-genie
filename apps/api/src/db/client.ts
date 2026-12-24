import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

const { Pool } = pg;

function resolveSslConfig(
  databaseUrl: string
): boolean | { rejectUnauthorized: boolean } {
  const override = process.env.DATABASE_SSL?.trim().toLowerCase();
  if (override === "false" || override === "0") {
    return false;
  }
  if (override === "true" || override === "1") {
    return { rejectUnauthorized: false };
  }

  try {
    const parsed = new URL(databaseUrl);
    const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
    if (sslMode === "disable") return false;
    if (sslMode === "require" || sslMode === "verify-full" || sslMode === "verify-ca") {
      return { rejectUnauthorized: false };
    }
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
    const isManagedCloud =
      host.includes("neon.tech") || host.includes("supabase.co") || host.includes("supabase.com");
    if (isManagedCloud || !isLocal) {
      return { rejectUnauthorized: false };
    }
  } catch {
    // Fallback to no SSL if URL cannot be parsed
  }

  return false;
}

let cachedPool: pg.Pool | null = null;
let cachedDb: ReturnType<typeof drizzle<typeof schema>> | null = null;

export function getPool(): pg.Pool {
  if (cachedPool) return cachedPool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }
  cachedPool = new Pool({
    connectionString,
    ssl: resolveSslConfig(connectionString),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  return cachedPool;
}

export function getDb() {
  if (cachedDb) return cachedDb;
  cachedDb = drizzle(getPool(), { schema });
  return cachedDb;
}

export async function closeDb(): Promise<void> {
  if (cachedPool) {
    await cachedPool.end();
    cachedPool = null;
    cachedDb = null;
  }
}

export async function checkDatabaseHealth(): Promise<{
  connected: boolean;
  error?: string;
}> {
  if (!process.env.DATABASE_URL) {
    return { connected: false, error: "DATABASE_URL is not configured" };
  }
  try {
    const pool = getPool();
    await pool.query("SELECT 1");
    return { connected: true };
  } catch (err) {
    return {
      connected: false,
      error: err instanceof Error ? err.message : "Unknown database error",
    };
  }
}
