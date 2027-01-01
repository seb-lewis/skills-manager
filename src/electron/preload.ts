import { contextBridge, ipcRenderer } from 'electron'
import type { SkillsBridge } from '../shared/types'

const bridge: SkillsBridge = {
  platform: process.platform,
  usage: () => ipcRenderer.invoke('skills:usage'),
  onUsageChanged: listener => {
    const handler = () => listener()
    ipcRenderer.on('skills:usageChanged', handler)
    return () => ipcRenderer.removeListener('skills:usageChanged', handler)
  },
  devices: () => ipcRenderer.invoke('skills:devices'),
  connectDevice: input => ipcRenderer.invoke('skills:connectDevice', input),
  removeDevice: id => ipcRenderer.invoke('skills:removeDevice', id),
  syncDevices: () => ipcRenderer.invoke('skills:syncDevices'),
  setAssignment: (id, assignment) => ipcRenderer.invoke('skills:setAssignment', { id, assignment }),
  copyAuditPrompt: () => ipcRenderer.invoke('skills:copyAuditPrompt'),
  acceptChanges: id => ipcRenderer.invoke('skills:acceptChanges', id),
  bulk: (action, ids) => ipcRenderer.invoke('skills:bulk', { action, ids }),
  restorePreview: () => ipcRenderer.invoke('skills:restorePreview'),
  restoreApply: previewId => ipcRenderer.invoke('skills:restoreApply', previewId),
  revealExport: () => ipcRenderer.invoke('skills:revealExport'),
  chooseFolder: () => ipcRenderer.invoke('skills:chooseFolder'),
  scan: () => ipcRenderer.invoke('skills:scan'),
  list: () => ipcRenderer.invoke('skills:list'),
  detail: id => ipcRenderer.invoke('skills:detail', id),
  setupPreview: () => ipcRenderer.invoke('skills:setupPreview'),
  setupApply: request => ipcRenderer.invoke('skills:setupApply', request),
  fixBrokenLinks: previewId => ipcRenderer.invoke('skills:fixBrokenLinks', previewId),
  enable: id => ipcRenderer.invoke('skills:enable', id),
  disable: id => ipcRenderer.invoke('skills:disable', id),
  setDestinations: (id, destinationIds, options) => ipcRenderer.invoke('skills:setDestinations', { id, destinationIds, options }),
  destinations: () => ipcRenderer.invoke('skills:destinations'),
  addDestination: input => ipcRenderer.invoke('skills:addDestination', input),
  updateDestination: input => ipcRenderer.invoke('skills:updateDestination', input),
  removeDestination: id => ipcRenderer.invoke('skills:removeDestination', id),
  resetDestination: id => ipcRenderer.invoke('skills:resetDestination', id),
  delete: id => ipcRenderer.invoke('skills:delete', id),
  removeMissing: id => ipcRenderer.invoke('skills:removeMissing', id),
  importPreview: source => ipcRenderer.invoke('skills:importPreview', source),
  importApply: request => ipcRenderer.invoke('skills:importApply', request),
  rescan: () => ipcRenderer.invoke('skills:rescan'),
  reveal: id => ipcRenderer.invoke('skills:reveal', id),
  browseMarketplace: () => ipcRenderer.invoke('skills:browseMarketplace'),
  cancelImport: () => ipcRenderer.invoke('skills:cancelImport'),
  syncStatus: () => ipcRenderer.invoke('skills:syncStatus'),
  syncConfigure: config => ipcRenderer.invoke('skills:syncConfigure', config),
  syncNow: () => ipcRenderer.invoke('skills:syncNow'),
  onSkillsChanged: listener => {
    const handler = () => listener()
    ipcRenderer.on('skills:changed', handler)
    return () => ipcRenderer.removeListener('skills:changed', handler)
  },
}

contextBridge.exposeInMainWorld('skillsManager', bridge)
