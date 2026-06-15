import type { VendorEngine, VendorInfo } from './types'
import { DoubaoEngine } from './doubao'
import { YuanbaoEngine } from './yuanbao'
import { getSetting } from '../database'

const engines = new Map<string, VendorEngine>()

// Register built-in engines
engines.set('doubao', new DoubaoEngine())
engines.set('yuanbao', new YuanbaoEngine())

export function getEngine(name: string): VendorEngine | undefined {
  return engines.get(name)
}

export function getAllEngines(): VendorEngine[] {
  return Array.from(engines.values())
}

export function getEngineNames(): string[] {
  return Array.from(engines.keys())
}

export function getAllVendorInfo(): VendorInfo[] {
  return getAllEngines().map((e) => ({
    name: e.name,
    displayName: e.displayName,
    homeUrl: e.homeUrl,
    enabled: getSetting(`vendor_enabled_${e.name}`) !== 'false'
  }))
}
