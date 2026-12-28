import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const cpMock = vi.hoisted(() => ({ execFileSync: vi.fn() }))
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual, execFileSync: cpMock.execFileSync }
})
vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  detail: vi.fn(),
  trace: vi.fn(),
  log: vi.fn()
}))

import * as logger from '../src/shared/logger'
import {
  expandWindowsPathVars,
  readWindowsRegistryPath,
  resolveZhixiaBinary,
  ZhixiaError
} from '../src/main/zhixia'

const USER_KEY = 'HKCU\\Environment'
const MACHINE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'

function makeZhixia(dir: string, name = 'zhixia.exe'): string {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, '#!/bin/sh\nexit 0\n', { encoding: 'utf8' })
  chmodSync(file, 0o755)
  return file
}

function registryOutput(value: string): string {
  return `\r\n    PATH    REG_EXPAND_SZ    ${value}\r\n`
}

function resolveLog(): Record<string, unknown> | undefined {
  const calls = vi.mocked(logger.info).mock.calls
  const match = [...calls].reverse().find((call) => call[1] === '[zhixia] resolve')
  return match?.[2] as Record<string, unknown> | undefined
}

describe('resolveZhixiaBinary (Windows registry PATH fallback)', () => {
  const originalPlatform = process.platform
  let tmp: string
  let savedPath: string | undefined
  let savedOverride: string | undefined
  let savedLocalAppData: string | undefined
  let savedSystemRoot: string | undefined
  let savedWindir: string | undefined
  let posixDir: string | undefined

  const setPlatform = (value: NodeJS.Platform) => {
    Object.defineProperty(process, 'platform', { value, configurable: true })
  }

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'douxia-winpath-'))
    savedPath = process.env.PATH
    savedOverride = process.env.DOUXIA_ZHIXIA_CLI
    savedLocalAppData = process.env.LOCALAPPDATA
    savedSystemRoot = process.env.SystemRoot
    savedWindir = process.env.windir
    posixDir = undefined
    delete process.env.DOUXIA_ZHIXIA_CLI
    setPlatform('win32')
    makeZhixia(join(tmp, 'System32'), 'reg.exe')
    process.env.SystemRoot = tmp
    cpMock.execFileSync.mockReset()
    cpMock.execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[1] === USER_KEY) return registryOutput('%LOCALAPPDATA%\\ZhiXia\\bin;')
      if (args[1] === MACHINE_KEY) return registryOutput('C:\\Windows\\System32;')
      return ''
    })
    vi.mocked(logger.info).mockClear()
  })

  afterEach(() => {
    setPlatform(originalPlatform)
    if (savedPath === undefined) delete process.env.PATH
    else process.env.PATH = savedPath
    if (savedOverride === undefined) delete process.env.DOUXIA_ZHIXIA_CLI
    else process.env.DOUXIA_ZHIXIA_CLI = savedOverride
    if (savedLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = savedLocalAppData
    if (savedSystemRoot === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = savedSystemRoot
    if (savedWindir === undefined) delete process.env.windir
    else process.env.windir = savedWindir
    if (posixDir) rmSync(posixDir, { recursive: true, force: true })
    rmSync(tmp, { recursive: true, force: true })
  })

  it('resolves from registry-user when the inherited process PATH is stale and logs bounded diagnostics', () => {
    const staleProcessDir = join(tmp, 'stale-process')
    mkdirSync(staleProcessDir, { recursive: true })
    const expected = makeZhixia(join(tmp, 'ZhiXia', 'bin'))
    process.env.PATH = staleProcessDir
    process.env.LOCALAPPDATA = tmp

    expect(resolveZhixiaBinary()).toBe(expected)
    expect(cpMock.execFileSync).toHaveBeenCalledWith(
      join(tmp, 'System32', 'reg.exe'), ['query', USER_KEY, '/v', 'PATH'],
      expect.objectContaining({ windowsHide: true })
    )
    expect(resolveLog()).toEqual(expect.objectContaining({
      source: 'registry-user',
      found: true,
      path: expected
    }))
    const fields = resolveLog() ?? {}
    expect(Object.keys(fields).sort()).toEqual(['candidates', 'found', 'path', 'source'])
    expect(typeof fields.candidates).toBe('number')
    expect(fields.path).not.toContain(staleProcessDir)
  })

  it('never queries the registry when name-on-PATH succeeds', () => {
    const expected = makeZhixia(join(tmp, 'on-path'))
    process.env.PATH = join(tmp, 'on-path')
    expect(resolveZhixiaBinary()).toBe(expected)
    expect(cpMock.execFileSync).not.toHaveBeenCalled()
    expect(resolveLog()).toEqual(expect.objectContaining({
      source: 'process-env', found: true, path: expected
    }))
  })

  it('prefers registry-user over registry-machine when both hold a binary', () => {
    const userBin = makeZhixia(join(tmp, 'user-bin'))
    makeZhixia(join(tmp, 'machine-bin'))
    process.env.PATH = ''
    process.env.LOCALAPPDATA = tmp
    cpMock.execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[1] === USER_KEY) return registryOutput(join(tmp, 'user-bin'))
      if (args[1] === MACHINE_KEY) return registryOutput(join(tmp, 'machine-bin'))
      return ''
    })

    expect(resolveZhixiaBinary()).toBe(userBin)
    expect(resolveLog()?.source).toBe('registry-user')
  })

  it('does not rescan registry entries already present in process PATH', () => {
    const userBin = join(tmp, 'user-bin')
    mkdirSync(userBin, { recursive: true })
    const machineBin = makeZhixia(join(tmp, 'machine-bin'))
    process.env.PATH = userBin
    cpMock.execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[1] === USER_KEY) return registryOutput(userBin)
      if (args[1] === MACHINE_KEY) return registryOutput(join(tmp, 'machine-bin'))
      return ''
    })

    expect(resolveZhixiaBinary()).toBe(machineBin)
    expect(resolveLog()).toEqual(expect.objectContaining({
      source: 'registry-machine',
      candidates: 5,
      found: true,
      path: machineBin
    }))
  })

  it('fails closed on an invalid DOUXIA_ZHIXIA_CLI with zero registry fallback', () => {
    makeZhixia(join(tmp, 'ZhiXia', 'bin'))
    process.env.LOCALAPPDATA = tmp
    process.env.DOUXIA_ZHIXIA_CLI = join(tmp, 'missing-zhixia.exe')

    expect(() => resolveZhixiaBinary()).toThrowError(ZhixiaError)
    try {
      resolveZhixiaBinary()
    } catch (err: any) {
      expect(err.kind).toBe('missing_binary')
    }
    expect(cpMock.execFileSync).not.toHaveBeenCalled()
    expect(resolveLog()).toEqual(expect.objectContaining({ source: 'none', found: false, path: '' }))
  })

  it('gives actionable stale-PATH and override guidance on Windows failure', () => {
    process.env.PATH = ''
    cpMock.execFileSync.mockReturnValue('')
    expect(() => resolveZhixiaBinary()).toThrowError(/旧 PATH/)
    try {
      resolveZhixiaBinary()
    } catch (err: any) {
      expect(err.message).toContain('注销并重新登录')
      expect(err.message).toContain('DOUXIA_ZHIXIA_CLI')
    }
  })

  it('keeps POSIX resolution byte-for-byte on process.env.PATH only', () => {
    setPlatform('linux')
    // Strip a Windows drive-letter colon so POSIX ':' splitting keeps the path intact.
    const rawPosixDir = join(tmp, 'posix-bin')
    posixDir = rawPosixDir.includes(':') ? rawPosixDir.slice(rawPosixDir.indexOf(':') + 1) : rawPosixDir
    const expected = makeZhixia(posixDir, 'zhixia')
    process.env.PATH = posixDir
    expect(resolveZhixiaBinary()).toBe(expected)
    expect(cpMock.execFileSync).not.toHaveBeenCalled()
    expect(readWindowsRegistryPath(USER_KEY)).toBe('')
    expect(resolveLog()?.source).toBe('process-env')

    process.env.PATH = ''
    vi.mocked(logger.info).mockClear()
    try {
      resolveZhixiaBinary()
      expect.unreachable('should throw missing_binary')
    } catch (err: any) {
      expect(err.kind).toBe('missing_binary')
      expect(err.message).not.toContain('旧 PATH')
    }
    expect(cpMock.execFileSync).not.toHaveBeenCalled()
  })

  it('expands %VAR% references case-insensitively and leaves unknown tokens verbatim', () => {
    expect(expandWindowsPathVars('%LOCALAPPDATA%\\ZhiXia\\bin;%SystemRoot%\\System32;%UNKNOWN_VAR%', {
      localappdata: 'C:\\Users\\tester\\AppData\\Local',
      SYSTEMROOT: 'C:\\Windows'
    })).toBe('C:\\Users\\tester\\AppData\\Local\\ZhiXia\\bin;C:\\Windows\\System32;%UNKNOWN_VAR%')
  })
})
