'use server'

import { revalidatePath } from 'next/cache'

// Temporary in-memory array to mock your database. 
// If you're using Prisma, Drizzle, or a direct database driver, swap this logic out!
let mockDatabase = [
    { id: "1", title: "Vintage Leather Jacket", price: 120.00, createdAt: new Date() },
    { id: "2", title: "Mechanical Keyboard", price: 89.99, createdAt: new Date() },
]

export async function getProducts() {
    // Simulate database query network latency
    await new Promise(resolve => setTimeout(resolve, 800))
    return mockDatabase
}

export async function createProduct(title: string, price: number) {
    await new Promise(resolve => setTimeout(resolve, 1000)) // Simulate writing time

    // Mimic database insert
    const newProduct = {
        id: crypto.randomUUID(),
        title,
        price,
        createdAt: new Date()
    }

    mockDatabase = [newProduct, ...mockDatabase]
    revalidatePath('/')
    return newProduct
}

export async function deleteProduct(id: string) {
    await new Promise(resolve => setTimeout(resolve, 800)) // Simulate network latency
    mockDatabase = mockDatabase.filter(p => p.id !== id)
    revalidatePath('/')
    return { success: true }
}