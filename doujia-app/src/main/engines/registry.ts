import type { VendorEngine, VendorInfo } from './types'
import { DoubaoEngine } from './doubao'
import { YuanbaoEngine } from './yuanbao'
import { DeepseekEngine } from './deepseek'
import { GptEngine } from './gpt'
import { getSetting } from '../database'

const engines = new Map<string, VendorEngine>()

// Register built-in engines
engines.set('doubao', new DoubaoEngine())
engines.set('yuanbao', new YuanbaoEngine())
engines.set('deepseek', new DeepseekEngine())
engines.set('gpt', new GptEngine())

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
  const vendors = getAllEngines().map((e) => {
    const settingKey = `vendor_enabled_${e.name}`
    const settingValue = getSetting(settingKey)
    // Default to enabled if setting doesn't exist or is not explicitly 'false'
    const enabled = settingValue === undefined || settingValue !== 'false'
    return {
      name: e.name,
      displayName: e.displayName,
      homeUrl: e.homeUrl,
      enabled
    }
  })
  return vendors
}
