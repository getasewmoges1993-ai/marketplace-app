import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@prisma/client"

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient }

let prismaClient: PrismaClient

if (globalForPrisma.prisma) {
    prismaClient = globalForPrisma.prisma
} else {
    // 1. Create a native pg connection pool
    const pool = new Pool({ connectionString: process.env.DATABASE_URL })

    // 2. Wrap it in Prisma's driver adapter
    const adapter = new PrismaPg(pool)

    // 3. Pass the adapter directly into the new Prisma 7 client configuration
    prismaClient = new PrismaClient({ adapter })
}

export const db = prismaClient

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db