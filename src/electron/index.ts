import { app, BrowserWindow, ipcMain, Menu, session, nativeTheme } from 'electron'
import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { trackUsage } from './usage'
import { createBridgeService } from './serviceAdapter'
import { isHeadlessArgs, runHeadless } from '../main/headless'
import { createSyncScheduler, isAutoSyncEnabled, normalizeSyncConfig, readSyncConfig } from '../main/sync'
import type { Assignment, DeviceInput, RemoteDevice, DestinationInput, DestinationUpdateInput, ImportApply, SyncConfig } from '../shared/types'

const cliArgs = process.argv.slice(app.isPackaged ? 1 : 2)
const headless = isHeadlessArgs(cliArgs)
const backgroundLaunch = !headless && cliArgs.includes('--background')

const directory = dirname(fileURLToPath(import.meta.url))
const page = pathToFileURL(join(directory, '../renderer/index.html')).href
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
if (devUrl && !/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(devUrl)) throw new Error('Invalid development URL.')
const allowedPage = new URL(devUrl || page).href
const isolatedHome = process.env.SKILLS_MANAGER_HOME
if (isolatedHome) {
  if (!isAbsolute(isolatedHome)) throw new Error('SKILLS_MANAGER_HOME must be an absolute path.')
  const userData = join(isolatedHome, '.skills_manager', 'electron')
  mkdirSync(userData, { recursive: true })
  app.setPath('userData', userData)
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || value.includes('\0')) throw new Error('Invalid text.')
  return value
}
function assignment(value: unknown): Assignment {
  const { deviceIds, excludedHarnesses } = value as Assignment
  if (!Array.isArray(excludedHarnesses) || (deviceIds !== undefined && !Array.isArray(deviceIds))) throw new Error('Invalid selection.')
  return { deviceIds: deviceIds?.map(text), excludedHarnesses: excludedHarnesses.map(text) }
}

function deviceInput(value: unknown): DeviceInput {
  const { id, name, host, user, port, paths } = value as RemoteDevice
  if (!paths || typeof paths !== 'object' || Array.isArray(paths) || !Object.keys(paths).length) throw new Error('Choose a harness.')
  const entries = Object.entries(paths).map(([id, folder]) => [text(id), text(folder)])
  return { id: id === undefined ? undefined : text(id), name: text(name), host: text(host), user: user === undefined ? undefined : text(user), port, paths: Object.fromEntries(entries) }
}

function selection(value: unknown): ImportApply {
  if (!value || typeof value !== 'object' || !('previewId' in value) || !('skillIds' in value) || !('destinations' in value)) throw new Error('Invalid selection.')
  const { previewId, skillIds, destinations } = value
  if (!Array.isArray(skillIds) || !Array.isArray(destinations) || skillIds.length > 10000 || destinations.length > 100) throw new Error('Invalid selection.')
  const names = 'names' in value ? value.names : undefined
  if (names !== undefined && (!Array.isArray(names) || names.length > 10000)) throw new Error('Invalid selection.')
  const parsedNames = names?.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('skillId' in entry) || !('name' in entry)) throw new Error('Invalid selection.')
    return { skillId: text(entry.skillId), name: text(entry.name) }
  })
  return { assignment: 'assignment' in value && value.assignment !== undefined ? assignment(value.assignment) : undefined, previewId: text(previewId), skillIds: skillIds.map(text), destinations: destinations.map(text), ...(parsedNames ? { names: parsedNames } : {}) }
}

function destinationInput(value: unknown): DestinationInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid destination.')
  const raw = value as Record<string, unknown>
  const name = text(raw.name)
  const folder = text(raw.path)
  const id = raw.id !== undefined ? text(raw.id) : undefined
  const icon = raw.icon !== undefined ? text(raw.icon) : undefined
  return { ...(id ? { id } : {}), name, path: folder, ...(icon ? { icon } : {}) }
}

function destinationUpdateInput(value: unknown): DestinationUpdateInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid destination.')
  const raw = value as Record<string, unknown>
  const id = text(raw.id)
  const name = raw.name !== undefined ? text(raw.name) : undefined
  const folder = raw.path !== undefined ? text(raw.path) : undefined
  let icon: string | null | undefined
  if ('icon' in raw && raw.icon !== undefined) {
    if (raw.icon === null || raw.icon === '') icon = null
    else icon = text(raw.icon)
  }
  if (name === undefined && folder === undefined && icon === undefined) throw new Error('Invalid destination.')
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(folder !== undefined ? { path: folder } : {}),
    ...(icon !== undefined ? { icon } : {}),
  }
}

function syncPatch(value: unknown): Partial<SyncConfig> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid sync configuration.')
  const raw = value as Record<string, unknown>
  const patch: Partial<SyncConfig> = {}
  if ('enabled' in raw) {
    if (typeof raw.enabled !== 'boolean') throw new Error('Invalid sync configuration.')
    patch.enabled = raw.enabled
  }
  if ('directory' in raw) {
    if (typeof raw.directory !== 'string' || raw.directory.length > 4096 || raw.directory.includes('\0')) throw new Error('Invalid sync directory.')
    patch.directory = raw.directory
  }
  if ('intervalSeconds' in raw) {
    if (typeof raw.intervalSeconds !== 'number' || !Number.isFinite(raw.intervalSeconds)) throw new Error('Invalid sync interval.')
    patch.intervalSeconds = raw.intervalSeconds
  }
  if ('deviceId' in raw && raw.deviceId !== undefined) {
    patch.deviceId = text(raw.deviceId)
  }
  return patch
}

if (headless) {
  app.dock?.hide()
  void app.whenReady().then(async () => {
    try {
      const output = await runHeadless(cliArgs)
      if (output.text) process.stdout.write(output.text + '\n')
      app.exit(output.exitCode)
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      app.exit(1)
    }
  })
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let window: BrowserWindow | undefined
  let dockVisible = !backgroundLaunch
  let appInitialized = false
  let pendingShowWindow = !backgroundLaunch
  let cleaningUp = false
  let showOrCreateWindow: (() => void) | undefined
  let resolvedPaths: ReturnType<typeof createBridgeService>['paths'] | undefined
  let scheduler: ReturnType<typeof createSyncScheduler> | undefined
  let hasDevices = false
  let cleanupBridge: (() => Promise<void>) | undefined

  if (backgroundLaunch) {
    app.dock?.hide()
  }

  const requestShowWindow = () => {
    if (cleaningUp) return
    if (appInitialized && showOrCreateWindow) showOrCreateWindow()
    else pendingShowWindow = true
  }

  app.on('second-instance', (_event, commandLine) => {
    const secondArgs = commandLine.slice(app.isPackaged ? 1 : 2)
    if (secondArgs.includes('--background')) return
    requestShowWindow()
  })

  app.on('activate', () => {
    if (backgroundLaunch && !appInitialized) return
    requestShowWindow()
  })

  app.on('before-quit', (event) => {
    if (cleaningUp) return
    event.preventDefault()
    cleaningUp = true
    void Promise.resolve()
      .then(() => scheduler?.stop())
      .then(() => cleanupBridge?.())
      .finally(() => app.quit())
  })

  app.on('window-all-closed', () => {
    if (cleaningUp) return
    void Promise.resolve()
      .then(async () => {
        if (!resolvedPaths) return false
        const config = await readSyncConfig(resolvedPaths).catch(() => normalizeSyncConfig(null))
        return hasDevices || isAutoSyncEnabled(config)
      })
      .then(autoSyncActive => {
        if (cleaningUp || window || pendingShowWindow || autoSyncActive) return
        if (process.platform !== 'darwin' || !dockVisible) app.quit()
      })
  })

  void app.whenReady().then(async () => {
    nativeTheme.themeSource = 'dark'
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
    const notify = () => {
      if (window && !window.isDestroyed()) window.webContents.send('skills:changed')
    }
    const { paths, bridge, cleanup, ready, scheduledSync, devices } = createBridgeService(() => scheduler?.reschedule(), notify)
    hasDevices = (await devices.list()).length > 0
    void ready.then(devices.schedule).catch(() => undefined)
    resolvedPaths = paths
    const usage = trackUsage(paths.home, () => {
      if (window && !window.isDestroyed()) window.webContents.send('skills:usageChanged')
    })
    cleanupBridge = async () => {
      await usage.stop()
      await cleanup()
    }
    // Bridge calls retain the recovery error until a rescan retries it.
    void ready.catch(() => undefined)
    // All IPC calls and scheduled syncs share one queue so no scan or sync observes an unfinished write.
    let queue: Promise<unknown> = Promise.resolve()
    const enqueue = <T>(action: () => Promise<T>): Promise<T> => {
      const result = queue.then(action)
      queue = result.catch(() => undefined)
      return result
    }
    let importGeneration = 0
    const mutations = new Set(['connectDevice', 'setAssignment', 'setupApply', 'importApply', 'enable', 'disable', 'bulk', 'delete',
      'removeMissing', 'acceptChanges', 'restoreApply', 'rescan', 'syncNow', 'addDestination', 'removeDestination', 'setDestinations'])
    const register = (name: string, action: (payload: unknown) => Promise<unknown>) => {
      ipcMain.handle(`skills:${name}`, (event, payload: unknown) => {
        if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== allowedPage) throw new Error('Untrusted request.')
        const generation = name === 'importPreview' ? ++importGeneration : importGeneration
        return enqueue(() => {
          if (name === 'importPreview' && generation !== importGeneration) throw new Error('Import canceled.')
          return action(payload).then(result => {
            if (mutations.has(name) && hasDevices) devices.schedule()
            return result
          })
        })
      })
    }
    register('usage', async () => usage.get())
    register('devices', () => bridge.devices())
    register('connectDevice', async value => {
      const result = await bridge.connectDevice(deviceInput(value))
      hasDevices = true
      return result
    })
    register('removeDevice', async value => {
      const result = await bridge.removeDevice(text(value))
      hasDevices = result.length > 0
      return result
    })
    register('syncDevices', () => bridge.syncDevices())
    register('setAssignment', value => {
      const raw = value as { id: unknown; assignment: unknown }
      return bridge.setAssignment(text(raw.id), assignment(raw.assignment))
    })
    register('copyAuditPrompt', () => bridge.copyAuditPrompt())
    register('bulk', value => {
      if (!value || typeof value !== 'object' || !('action' in value) || !('ids' in value) || !Array.isArray(value.ids) || !value.ids.length || value.ids.length > 10000 || !['enable', 'disable', 'delete', 'keep'].includes(String(value.action))) throw new Error('Invalid bulk action.');
      return bridge.bulk(value.action as 'enable' | 'disable' | 'delete' | 'keep', value.ids.map(text));
    })
    register('restorePreview', () => bridge.restorePreview())
    register('restoreApply', value => bridge.restoreApply(text(value)))
    register('revealExport', () => bridge.revealExport())
    register('chooseFolder', () => bridge.chooseFolder())
    register('scan', () => bridge.scan())
    register('list', () => bridge.list())
    register('detail', value => bridge.detail(text(value)))
    register('setupPreview', () => bridge.setupPreview())
    register('setupApply', value => bridge.setupApply(selection(value)))
    register('fixBrokenLinks', value => bridge.fixBrokenLinks(text(value)))
    register('enable', value => bridge.enable(text(value)))
    register('disable', value => bridge.disable(text(value)))
    register('setDestinations', value => {
      if (!value || typeof value !== 'object' || !('id' in value) || !('destinationIds' in value) || !Array.isArray(value.destinationIds) || value.destinationIds.length > 100) throw new Error('Invalid destinations.')
      const raw = value as { id: unknown; destinationIds: unknown[]; options?: unknown }
      let options: { keepUnmapped?: boolean } | undefined
      if (raw.options !== undefined) {
        if (!raw.options || typeof raw.options !== 'object' || Array.isArray(raw.options)) throw new Error('Invalid destinations.')
        const keepUnmapped = (raw.options as Record<string, unknown>).keepUnmapped
        if (keepUnmapped !== undefined && typeof keepUnmapped !== 'boolean') throw new Error('Invalid destinations.')
        options = keepUnmapped !== undefined ? { keepUnmapped } : undefined
      }
      return bridge.setDestinations(text(raw.id), raw.destinationIds.map(text), options)
    })
    register('destinations', () => bridge.destinations())
    register('addDestination', value => bridge.addDestination(destinationInput(value)))
    register('updateDestination', value => bridge.updateDestination(destinationUpdateInput(value)))
    register('removeDestination', value => bridge.removeDestination(text(value)))
    register('resetDestination', value => bridge.resetDestination(text(value)))
    register('delete', value => bridge.delete(text(value)))
    register('acceptChanges', value => bridge.acceptChanges(text(value)))
    register('removeMissing', value => bridge.removeMissing(text(value)))
    register('importPreview', value => bridge.importPreview(text(value)))
    register('importApply', value => bridge.importApply(selection(value)))
    register('rescan', () => bridge.rescan())
    register('reveal', value => bridge.reveal(text(value)))
    register('browseMarketplace', () => bridge.browseMarketplace())
    register('syncStatus', () => bridge.syncStatus())
    register('syncConfigure', value => bridge.syncConfigure(syncPatch(value)))
    register('syncNow', () => bridge.syncNow())
    ipcMain.handle('skills:cancelImport', event => {
      if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== allowedPage) throw new Error('Untrusted request.')
      importGeneration++
      return bridge.cancelImport()
    })
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'" + (devUrl ? ' ws://localhost:* ws://127.0.0.1:*' : '') + "; object-src 'none'; frame-src 'none'; base-uri 'none'"] } })
    })
    const createWindow = () => {
      const isWin = process.platform === 'win32'
      window = new BrowserWindow({
        width: 1240,
        height: 820,
        minWidth: 760,
        minHeight: 560,
        title: 'Skills Manager',
        backgroundColor: '#101012',
        ...(isWin ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { color: '#101012', symbolColor: '#d4d4dc', height: 36 },
          autoHideMenuBar: true,
        } : {}),
        webPreferences: {
          preload: join(directory, '../preload/index.cjs'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      })
      if (isWin) window.setMenuBarVisibility(false)
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', event => event.preventDefault())
      window.webContents.on('will-attach-webview', event => event.preventDefault())
      void window.loadURL(allowedPage)
      window.on('closed', () => { window = undefined })
    }
    showOrCreateWindow = () => {
      if (cleaningUp) return
      if (process.platform === 'darwin' && !dockVisible) {
        dockVisible = true
        void app.dock?.show()
      }
      if (window && !window.isDestroyed()) {
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        return
      }
      createWindow()
      if (process.platform === 'darwin') app.focus()
    }
    scheduler = createSyncScheduler(
      paths,
      () => enqueue(() => scheduledSync()),
      result => {
        if (result.changed && hasDevices) devices.schedule()
        if (result.changed && window && !window.isDestroyed()) {
          window.webContents.send('skills:changed')
        }
      },
      () => {
        if (cleaningUp || window || pendingShowWindow || hasDevices) return
        if (process.platform !== 'darwin' || !dockVisible) app.quit()
      },
    )
    const initialConfig = await readSyncConfig(paths).catch(() => normalizeSyncConfig(null))
    appInitialized = true
    if (cleaningUp) return
    if (pendingShowWindow) {
      pendingShowWindow = false
      showOrCreateWindow()
      scheduler.start()
    } else if (hasDevices || isAutoSyncEnabled(initialConfig)) {
      scheduler.start()
    } else {
      app.quit()
    }
  })
}
