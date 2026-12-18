// First-run guided tour persistence + manual restart event.
export const TOUR_DONE_KEY = 'webws:tour:v1:done'
export const TOUR_START_EVENT = 'webws:start-tour'

export function isTourDone(): boolean {
  try {
    return localStorage.getItem(TOUR_DONE_KEY) === '1'
  } catch {
    return false
  }
}

export function markTourDone(): void {
  try {
    localStorage.setItem(TOUR_DONE_KEY, '1')
  } catch {
    // ignore storage errors
  }
}

export function resetTourDone(): void {
  try {
    localStorage.removeItem(TOUR_DONE_KEY)
  } catch {
    // ignore storage errors
  }
}

export function startTour(): void {
  try {
    window.dispatchEvent(new CustomEvent(TOUR_START_EVENT))
  } catch {
    // ignore
  }
}
