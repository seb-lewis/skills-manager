import { Worker } from 'node:worker_threads'
import type { UsageReport } from '../shared/types'

export function trackUsage(home: string, notify: () => void) {
  let report: UsageReport = { scanning: true, sources: [], skills: {} }
  let worker: Worker | undefined
  function refresh() {
    if (worker) return
    worker = new Worker(new URL('./usageWorker.js', import.meta.url), { workerData: { home } })
    worker.on('message', (next: UsageReport) => {
      if (next.scanning && !report.scanning) return
      report = next
      notify()
    })
    worker.on('error', () => {
      report = { ...report, scanning: false, error: 'Could not read skill history.' }
      notify()
    })
    worker.on('exit', () => { worker = undefined })
  }
  const timer = setInterval(refresh, 60_000)
  timer.unref()
  return {
    get() {
      if (report.scanning) refresh()
      return report
    },
    async stop() {
      clearInterval(timer)
      await worker?.terminate()
    },
  }
}
