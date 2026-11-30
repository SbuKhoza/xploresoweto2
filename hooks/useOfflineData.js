"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { getOfflineData, storeOfflineData, isOnline } from "../utils/offlineData"
import { getDocs, query, orderBy, limit } from "firebase/firestore"
import { isPublicContent, publicCollectionRef, sortAndLimit } from "../utils/publicContent"

// Shared across every hook instance (Home alone reads `homescreen` through several hooks):
//  - simultaneous reads of one collection share ONE Firestore request
//  - after a successful read, the other instances of that collection are updated from it instead of reading again
const inflightReads = new Map()   // key -> Promise<rows>
const subscribers = new Map()     // collectionName -> Set<(rows) => void>
const readKey = (name, o, isPublic) => (isPublic ? name : `${name}|${o.orderByField || ""}|${o.limitCount || ""}`)
const sharedRead = (name, o) => {
  const isPublic = isPublicContent(name)
  const key = readKey(name, o, isPublic)
  if (inflightReads.has(key)) return inflightReads.get(key)
  const p = (async () => {
    let q = publicCollectionRef(name)
    if (!isPublic && o.orderByField) q = query(q, orderBy(o.orderByField))
    if (!isPublic && o.limitCount) q = query(q, limit(o.limitCount))
    const snapshot = await getDocs(q)
    const rows = []
    snapshot.forEach((d) => rows.push({ id: d.id, ...d.data() }))
    return rows
  })().finally(() => inflightReads.delete(key))
  inflightReads.set(key, p)
  return p
}
export const resetOfflineDataForTests = () => { inflightReads.clear(); subscribers.clear() }

export const useOfflineData = (collectionName, options = {}) => {
  const [data, setData] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [isOfflineMode, setIsOfflineMode] = useState(false)
  const [lastUpdated, setLastUpdated] = useState(null)

  // Use refs to prevent infinite loops
  const optionsRef = useRef(options)
  const isMountedRef = useRef(true)
  const lastFetchRef = useRef(0)

  // Update options ref when options change
  useEffect(() => {
    optionsRef.current = options
  }, [options])

  // Create storage key
  const getStorageKey = useCallback(() => {
    return `collection_${collectionName}`
  }, [collectionName])

  const dataRef = useRef([])
  const runRef = useRef(null)
  const selfRef = useRef(null)
  const apply = useCallback((rows, at) => {
    if (!isMountedRef.current) return
    const next = isPublicContent(collectionName) ? sortAndLimit(rows, optionsRef.current.orderByField, optionsRef.current.limitCount) : rows
    dataRef.current = next
    setData(next)
    setLastUpdated(at ? new Date(at) : new Date())
    setError(null)
    setIsOfflineMode(false)
  }, [collectionName])

  // Another hook instance read this collection successfully: take its result instead of reading again
  useEffect(() => {
    const set = subscribers.get(collectionName) || new Set()
    subscribers.set(collectionName, set)
    const fn = (rows, at) => apply(rows, at)
    selfRef.current = fn
    set.add(fn)
    return () => { set.delete(fn) }
  }, [collectionName, apply])

  /**
   * refresh({ force }) -> Promise<{ ok, skipped?, offline? }>   (never rejects)
   *  - automatic refreshes are throttled to one per second; `force` (an explicit pull-to-refresh) is not, but is still de-duplicated
   *  - the stored cache is replaced only by a SUCCESSFUL read, so a failed or offline refresh keeps both the cache and what is on screen
   */
  const refresh = useCallback((opts) => {
    const force = opts === true || opts?.force === true
    if (runRef.current) return runRef.current
    const now = Date.now()
    if (!force && now - lastFetchRef.current < 1000) return Promise.resolve({ ok: true, skipped: true })
    lastFetchRef.current = now
    if (!isMountedRef.current) return Promise.resolve({ ok: false })

    const run = (async () => {
      const storageKey = getStorageKey()
      const loadCache = async () => {
        const offlineResult = await getOfflineData(storageKey)
        if (!isMountedRef.current) return
        if (offlineResult && offlineResult.data) {
          dataRef.current = offlineResult.data
          setData(offlineResult.data)
          setLastUpdated(offlineResult.metadata?.lastUpdated ? new Date(offlineResult.metadata.lastUpdated) : null)
        }
      }
      try {
        setLoading(true)
        if (!force) setError(null)
        const online = await isOnline()
        if (isMountedRef.current) setIsOfflineMode(!online)

        if (!online) {
          if (dataRef.current.length === 0) await loadCache()            // keep what is shown; only fill an empty screen from the cache
          return { ok: false, offline: true }
        }
        const rows = await sharedRead(collectionName, optionsRef.current)
        const at = Date.now()
        apply(rows, at)
        subscribers.get(collectionName)?.forEach((fn) => { if (fn !== selfRef.current) { try { fn(rows, at) } catch { /* one instance must not break the others */ } } })
        if (isMountedRef.current) await storeOfflineData(storageKey, dataRef.current, { collectionName, fetchedAt: at })
        return { ok: true }
      } catch (err) {
        console.error(`❌ Error fetching data for ${collectionName}:`, err)
        if (isMountedRef.current) {
          setError(err)
          setIsOfflineMode(true)
          if (dataRef.current.length === 0) { try { await loadCache() } catch { /* nothing cached */ } }
        }
        return { ok: false, error: err }
      } finally {
        if (isMountedRef.current) setLoading(false)
      }
    })().finally(() => { runRef.current = null })
    runRef.current = run
    return run
  }, [collectionName, getStorageKey, apply])

  // Initial data load
  useEffect(() => {
    isMountedRef.current = true
    refresh()

    return () => {
      isMountedRef.current = false
    }
  }, [refresh])

  // Background refresh based on maxAgeMinutes
  useEffect(() => {
    if (!optionsRef.current.maxAgeMinutes || !optionsRef.current.enableBackgroundRefresh) {
      return
    }

    const interval = setInterval(async () => {
      if (!isMountedRef.current) return

      const online = await isOnline()
      if (online && lastUpdated) {
        const ageInMinutes = (Date.now() - lastUpdated.getTime()) / (1000 * 60)
        if (ageInMinutes >= optionsRef.current.maxAgeMinutes) {
          refresh()
        }
      }
    }, 60000) // Check every minute

    return () => clearInterval(interval)
  }, [lastUpdated, refresh])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isMountedRef.current = false
    }
  }, [])

  return {
    data,
    loading,
    error,
    isOffline: isOfflineMode,
    lastUpdated,
    refresh,
  }
}
