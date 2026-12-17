// Single-leader coordination between browser tabs of the same origin.
//
// All tabs share one IndexedDB (same account credentials), so two tabs
// connecting the same WhatsApp account at once make the server kick one of
// them with "connection replaced" (440) — and the kicked tab never recovers.
// We use the Web Locks API to elect one leader tab that owns the sockets;
// other tabs stay in standby with a clear notice and take over when the
// leader closes (or when the user clicks "在此标签页连接").

export type TabRole = 'leader' | 'follower'

interface TabLockHooks {
  onRole: (role: TabRole) => void
  /** Called on the leader before giving up the lock (dispose sockets etc.). */
  onStepDown: () => void
}

const LOCK_NAME = 'webws-account-leader'
const CHANNEL_NAME = 'webws-tab-channel'
const TAB_ID = Math.random().toString(36).slice(2) + Date.now().toString(36)

let channel: BroadcastChannel | null = null
let releaseHold: (() => void) | null = null
let currentRole: TabRole | null = null
let hooks: TabLockHooks | null = null
let queued = false

function locksAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.locks && typeof navigator.locks.request === 'function'
}

function ensureChannel(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return
  try {
    channel = new BroadcastChannel(CHANNEL_NAME)
    channel.onmessage = (ev: MessageEvent) => {
      const msg = ev.data
      if (!msg || typeof msg !== 'object' || msg.from === TAB_ID) return
      if (msg.type === 'takeover' && currentRole === 'leader') {
        stepDown()
      }
    }
  } catch {
    channel = null
  }
}

function enqueueTakeover(): void {
  if (queued || !locksAvailable()) return
  queued = true
  void navigator.locks
    .request(LOCK_NAME, () => {
      // The previous leader closed or stepped down; reload so this tab
      // re-initializes cleanly as the leader.
      try {
        location.reload()
      } catch {
        // ignore
      }
      return new Promise<void>(() => {})
    })
    .catch(() => {
      queued = false
    })
}

function stepDown(): void {
  if (currentRole !== 'leader') return
  currentRole = 'follower'
  const release = releaseHold
  releaseHold = null
  try {
    hooks?.onStepDown()
  } catch {
    // ignore
  }
  try {
    hooks?.onRole('follower')
  } catch {
    // ignore
  }
  try {
    release?.()
  } catch {
    // ignore
  }
  // Wait briefly so the tab that requested the takeover acquires first.
  setTimeout(() => {
    if (currentRole === 'follower') enqueueTakeover()
  }, 2000)
}

/** Decide whether this tab is the leader. Follower tabs queue an automatic reload once the leader goes away. */
export function initTabLock(h: TabLockHooks): Promise<TabRole> {
  hooks = h
  ensureChannel()
  if (!locksAvailable()) {
    currentRole = 'leader'
    return Promise.resolve('leader')
  }
  return new Promise<TabRole>((resolve) => {
    let decided = false
    const holdPromise = new Promise<void>((resolveHold) => {
      releaseHold = resolveHold
    })
    void navigator.locks
      .request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          if (!decided) {
            decided = true
            currentRole = 'follower'
            resolve('follower')
          }
          return
        }
        if (!decided) {
          decided = true
          currentRole = 'leader'
          resolve('leader')
        }
        await holdPromise
      })
      .catch(() => {
        if (!decided) {
          decided = true
          currentRole = 'leader'
          resolve('leader')
        }
      })
  }).then((role) => {
    if (role === 'follower') enqueueTakeover()
    return role
  })
}

/** Ask the current leader tab to hand over the connection to this tab. */
export function takeOverTab(): void {
  ensureChannel()
  try {
    channel?.postMessage({ type: 'takeover', from: TAB_ID })
  } catch {
    // ignore
  }
  // If the leader is already gone, acquire immediately.
  if (locksAvailable() && !queued) {
    enqueueTakeover()
  }
}
