'use client'

import {
  useState,
  useEffect,
  useTransition,
  useActionState,
  useRef,
  useOptimistic,
  startTransition
} from "react"
import { useFormStatus } from "react-dom"
import Dexie, { type Table } from "dexie"
import { createProduct, deleteProduct, getProducts } from "./actions"

// --- 1. LOCAL DATABASE SCHEMA (Dexie / IndexedDB) ---
interface Product {
  id: string
  title: string
  price: number
  createdAt: Date
  syncStatus: 'synced' | 'pending-add' | 'pending-delete' | 'failed'
}

class MarketplaceOfflineDB extends Dexie {
  products!: Table<Product, string>

  constructor() {
    super("MarketplaceOfflineDB")
    this.version(1).stores({
      products: 'id, title, price, createdAt, syncStatus'
    })
  }
}

const db = new MarketplaceOfflineDB()

// --- 2. CROSS-TAB SYNC CHANNEL ---
const syncChannel = typeof window !== 'undefined'
  ? new BroadcastChannel('marketplace_sync_channel')
  : null

const inputStyle = "w-full p-2.5 rounded bg-gray-800 border border-gray-700 text-white placeholder-gray-500 outline-none focus:border-blue-500 transition-colors"

/**
 * DECOUPLED ACTION BUTTON
 */
function SubmitButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-800 text-white font-medium py-2 px-4 rounded transition-colors flex items-center justify-center space-x-2"
    >
      {pending ? (
        <>
          <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
          <span>Writing locally & syncing...</span>
        </>
      ) : (
        <span>Add Product</span>
      )}
    </button>
  )
}

/**
 * MAIN ENTERPRISE DISTRIBUTED APP
 */
export default function Phase7Marketplace() {
  const [products, setProducts] = useState<Product[]>([])
  const [isOnline, setIsOnline] = useState(true)
  const [searchTerm, setSearchTerm] = useState('')
  const [deferredSearch, setDeferredSearch] = useState('')
  const [isSearching, startSearchTransition] = useTransition()
  const [syncing, setSyncing] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)

  // Optimistic updates matching the exact array state signature
  const [optimisticProducts, setOptimisticProducts] = useOptimistic(
    products,
    (state, action: { type: 'ADD' | 'DELETE'; payload: any }) => {
      switch (action.type) {
        case 'ADD':
          return [action.payload, ...state]
        case 'DELETE':
          return state.filter(p => p.id !== action.payload)
        default:
          return state
      }
    }
  )

  // --- 3. REFRESH LOCAL STATE FROM INDEXEDDB ---
  const refreshLocalState = async () => {
    const localData = await db.products.orderBy('createdAt').reverse().toArray()
    setProducts(localData)
  }

  // --- 4. BACKGROUND SYNCHRONIZATION QUEUE ---
  const runBackgroundSync = async () => {
    if (typeof window !== 'undefined' && !navigator.onLine || syncing) return
    setSyncing(true)

    try {
      const pendingAdds = await db.products.where('syncStatus').equals('pending-add').toArray()
      const pendingDeletes = await db.products.where('syncStatus').equals('pending-delete').toArray()

      for (const product of pendingAdds) {
        try {
          await createProduct(product.title, product.price)
          await db.products.update(product.id, { syncStatus: 'synced' })
        } catch (e) {
          await db.products.update(product.id, { syncStatus: 'failed' })
        }
      }

      for (const product of pendingDeletes) {
        try {
          await deleteProduct(product.id)
          await db.products.delete(product.id)
        } catch (e) {
          await db.products.update(product.id, { syncStatus: 'failed' })
        }
      }

      const remoteData = await getProducts()
      await db.products.clear()
      await db.products.bulkAdd(
        remoteData.map((p: any) => ({
          id: p.id,
          title: p.title,
          price: p.price,
          createdAt: new Date(p.createdAt),
          syncStatus: 'synced'
        }))
      )
    } catch (err) {
      console.warn("Background sync failed; network is likely unstable.")
    } finally {
      await refreshLocalState()
      setSyncing(false)
      syncChannel?.postMessage('REFRESH_DATA')
    }
  }

  // --- 5. SYSTEM EVENT LISTENERS ---
  useEffect(() => {
    setIsOnline(navigator.onLine)
    refreshLocalState()
    runBackgroundSync()

    const handleOnline = () => { setIsOnline(true); runBackgroundSync() }
    const handleOffline = () => setIsOnline(false)

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)

    if (syncChannel) {
      syncChannel.onmessage = (event) => {
        if (event.data === 'REFRESH_DATA') {
          refreshLocalState()
        }
      }
    }

    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  // --- 6. FORM ACTION (Implicitly handles transitions for useOptimistic) ---
  const [formState, formAction] = useActionState(
    async (prevState: any, formData: FormData) => {
      const title = formData.get("title") as string
      const priceInput = formData.get("price") as string
      const parsedPrice = parseFloat(priceInput)

      if (!title.trim() || !priceInput || parsedPrice < 0) {
        return { error: "Form inputs failed schema validation." }
      }

      const newProduct: Product = {
        id: crypto.randomUUID(),
        title,
        price: parsedPrice,
        createdAt: new Date(),
        syncStatus: 'pending-add'
      }

      // Safe optimistic dispatch inside Form Action context
      setOptimisticProducts({ type: 'ADD', payload: newProduct })

      await db.products.add(newProduct)
      await refreshLocalState()
      syncChannel?.postMessage('REFRESH_DATA')
      formRef.current?.reset()

      if (navigator.onLine) {
        runBackgroundSync()
      }

      return { error: null }
    },
    { error: null }
  )

  // --- 7. EXPLICIT TRANSITION FOR DELETIONS ---
  const handleDelete = async (product: Product) => {
    // FIXED: Wrapped in startTransition to satisfy strict React 19 laws
    startTransition(async () => {
      setOptimisticProducts({ type: 'DELETE', payload: product.id })

      if (product.syncStatus === 'pending-add') {
        await db.products.delete(product.id)
      } else {
        await db.products.update(product.id, { syncStatus: 'pending-delete' })
      }

      await refreshLocalState()
      syncChannel?.postMessage('REFRESH_DATA')

      if (navigator.onLine) {
        runBackgroundSync()
      }
    })
  }

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value
    setSearchTerm(val)
    startSearchTransition(() => {
      setDeferredSearch(val)
    })
  }

  const filteredItems = optimisticProducts.filter(p =>
    p.title.toLowerCase().includes(deferredSearch.toLowerCase())
  )

  return (
    <div className="p-4 md:p-12 font-sans bg-gray-950 min-h-screen text-white">
      <div className={`p-2 mb-6 rounded text-center text-xs font-bold transition-colors ${isOnline ? 'bg-green-950/40 text-green-400 border border-green-800' : 'bg-yellow-950/40 text-yellow-500 border border-yellow-800'
        }`}>
        {isOnline
          ? `🟢 System Online — Real-time Distributed Sync Active ${syncing ? '(Syncing...)' : ''}`
          : '🟡 Working Offline — Local Dexie DB Active. Writes will sync when reconnected.'
        }
      </div>

      <div className="max-w-5xl mx-auto mb-8">
        <h1 className="text-3xl font-extrabold tracking-tight">Enterprise Multi-Tab Marketplace</h1>
        <p className="text-gray-400 text-sm mt-1">
          Next.js State Phase 7: IndexedDB Database Cache, Multi-Tab Sync, & FIFO Queue Processing.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto mb-6">
        <div className="bg-gray-900 p-4 rounded border border-gray-800 flex flex-col justify-between">
          <div>
            <label className="block text-sm text-gray-400 mb-2 font-medium">Search Cache</label>
            <div className="relative">
              <input
                type="text"
                value={searchTerm}
                placeholder="Search..."
                onChange={handleSearchChange}
                className={inputStyle}
              />
              {isSearching && (
                <div className="absolute right-3 top-3.5">
                  <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                </div>
              )}
            </div>
          </div>
          <span className="text-xs text-gray-500 mt-4 block">Multi-Tab Sync Ready</span>
        </div>

        <form
          ref={formRef}
          action={formAction}
          className="bg-gray-900 p-4 rounded border border-gray-800 space-y-4 md:col-span-2"
        >
          {formState?.error && (
            <div className="p-3 text-sm bg-red-950/40 border border-red-900/60 text-red-400 rounded">
              ⚠️ {formState.error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm text-gray-400 mb-1.5 font-medium">Product Name</label>
              <input name="title" type="text" required placeholder="Item..." className={inputStyle} />
            </div>
            <div>
              <label className="block text-sm text-gray-400 mb-1.5 font-medium">Price (USD)</label>
              <input name="price" type="number" step="0.01" min="0" required placeholder="9.99" className={inputStyle} />
            </div>
          </div>

          <SubmitButton />
        </form>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-5xl mx-auto">
        <div className="bg-gray-900 p-4 rounded border border-gray-800">
          <h2 className="text-xl font-semibold mb-4">Database Listings</h2>
          {filteredItems.length === 0 ? (
            <p className="text-gray-500 text-sm py-4 text-center">No inventory found</p>
          ) : (
            <ul className="space-y-2">
              {/* FIXED: Compounded composite tracking key mapping */}
              {filteredItems.map((product, idx) => (
                <li
                  key={`item-${product.id}-${product.syncStatus}-${idx}`}
                  className={`p-3 bg-gray-950 border rounded flex justify-between items-center ${product.syncStatus === 'pending-delete'
                      ? 'border-red-900/40 opacity-40 line-through'
                      : product.syncStatus === 'pending-add'
                        ? 'border-blue-900/50 border-dashed animate-pulse'
                        : 'border-gray-800'
                    }`}
                >
                  <div>
                    <span className="block font-medium">{product.title}</span>
                    <span className="text-[10px] uppercase font-bold tracking-wider">
                      {product.syncStatus === 'synced' && <span className="text-green-500">● Synced</span>}
                      {product.syncStatus === 'pending-add' && <span className="text-blue-400">● Saving to Cloud</span>}
                      {product.syncStatus === 'pending-delete' && <span className="text-red-500">● Deleting...</span>}
                      {product.syncStatus === 'failed' && <span className="text-red-600">● Connection Timeout</span>}
                    </span>
                  </div>
                  <div className="flex items-center space-x-3">
                    <span className="text-green-400 font-semibold">${product.price.toFixed(2)}</span>
                    <button
                      onClick={() => handleDelete(product)}
                      className="text-gray-500 hover:text-red-400 p-1 transition-colors"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-gray-900 p-4 rounded border border-gray-800">
          <h2 className="text-xl font-semibold mb-4">IndexedDB Cache Table</h2>
          <ul className="space-y-2 max-h-[350px] overflow-y-auto">
            {/* FIXED: Compounded composite audit tracking key mapping */}
            {products.map((p, idx) => (
              <li key={`audit-${p.id}-${p.syncStatus}-${idx}`} className="p-2.5 bg-gray-950 rounded border border-gray-900 text-xs font-mono flex justify-between">
                <span className="text-gray-400">{p.id.substring(0, 8)}...</span>
                <span className="text-gray-300 truncate max-w-[120px]">{p.title}</span>
                <span className={`px-2 py-0.2 rounded text-[10px] font-bold ${p.syncStatus === 'synced' ? 'bg-green-950/80 text-green-400' : 'bg-blue-950/80 text-blue-400'
                  }`}>
                  {p.syncStatus.toUpperCase()}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}