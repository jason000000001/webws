// Cooperative yielding for long-running loops. Every `await` that settles on
// an already-resolved value keeps running as a microtask, so a loop over
// thousands of messages never lets the browser handle input or paint. These
// helpers hand control back to the event loop between slices.

let channel: MessageChannel | null = null

/** Resume on a macrotask (not clamped like nested setTimeout(0)). */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === 'undefined') {
      setTimeout(resolve, 0)
      return
    }
    if (!channel) channel = new MessageChannel()
    channel.port1.onmessage = () => resolve()
    channel.port2.postMessage(0)
  })
}

/** True every `every` iterations (1-based counter), i.e. at `every`, `2*every`, … */
export function everyNth(i: number, every: number): boolean {
  return (i + 1) % every === 0
}
