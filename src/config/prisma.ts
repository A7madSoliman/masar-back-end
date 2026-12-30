import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { env } from "./env.js";

const globalForPrisma = globalThis as typeof globalThis & {
  __masarPgPool?: pg.Pool;
  __masarPrisma?: PrismaClient;
};

const pool =
  globalForPrisma.__masarPgPool ??
  new pg.Pool({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });

export const prisma =
  globalForPrisma.__masarPrisma ??
  new PrismaClient({ adapter: new PrismaPg(pool) });

globalForPrisma.__masarPgPool = pool;
globalForPrisma.__masarPrisma = prisma;

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
  await pool.end();
  delete globalForPrisma.__masarPrisma;
  delete globalForPrisma.__masarPgPool;
}
