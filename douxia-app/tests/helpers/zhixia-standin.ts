/**
 * Shared stand-in `zhixia` binary for E2E specs that need a canned AI answer.
 *
 * TODO-044 removed the main-process `fetch` seam, so specs stub the AI at the
 * binary boundary instead: the app resolves the stand-in through the strict
 * `DOUXIA_ZHIXIA_CLI` override and reads the canned answer from
 * `FAKE_CONTENT_FILE` at every spawn — the spec rewrites that one file to
 * change the answer between tests (no app restart needed).
 *
 * The stand-in never touches the real KylinKeystore (`--secret-set` exits 0
 * without writing anything) and never calls a real model.
 */
import { chmodSync, writeFileSync } from 'fs'
import { join } from 'path'

export interface ZhixiaStandin {
  /** Absolute path to the stand-in script (pass as DOUXIA_ZHIXIA_CLI). */
  bin: string
  /** Absolute path to the canned-answer file (pass as FAKE_CONTENT_FILE). */
  contentFile: string
  /** Rewrite the canned answer for the next agent spawn. */
  setContent(content: string): void
}

export function createZhixiaStandin(dir: string, initialContent: string): ZhixiaStandin {
  const bin = join(dir, 'zhixia-standin.mjs')
  const contentFile = join(dir, 'fake-answer.txt')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { readFileSync, appendFileSync } from 'fs'
const args = process.argv.slice(2)
let input = ''
try { input = readFileSync(0, 'utf8') } catch { input = '' }
const text = process.env.FAKE_CONTENT_FILE ? readFileSync(process.env.FAKE_CONTENT_FILE, 'utf8') : ''
const rf = process.env.FAKE_RECORD_FILE
if (rf) appendFileSync(rf, JSON.stringify({ argv: args, stdin: input, answerHead: text.slice(0, 120) }) + '\\n')
const mode = process.env.FAKE_MODE || 'ok'
if (args.includes('--secret-set')) process.exit(0)
if (args.includes('--list-tools')) {
  console.log(JSON.stringify([{ tool: 'zhixia', available: true, compatible: true, version: 'e2e', reason: '' }]))
  process.exit(0)
}
if (args.includes('--prompt-stdin')) {
  if (mode === 'fatal') process.exit(1)
  if (mode === 'timeout') process.exit(124)
  console.log(JSON.stringify({ schema_version: 1, type: 'run_start', run_id: 'r' }))
  console.log(JSON.stringify({ schema_version: 1, type: 'assistant_delta', text }))
  console.log(JSON.stringify({ schema_version: 1, type: 'result', status: 'ok', turns: 1 }))
  process.exit(0)
}
process.exit(0)
`,
    'utf8'
  )
  chmodSync(bin, 0o755)
  const setContent = (content: string) => writeFileSync(contentFile, content, 'utf8')
  setContent(initialContent)
  return { bin, contentFile, setContent }
}

/** Settings rows that configure the active AI profile directly (no legacy
 * credentials, no migration run, no keystore interaction). */
export function aiProfileSettingsRows(): Array<[string, string]> {
  const profiles = JSON.stringify([
    { name: '默认', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://e2e.invalid/v1', model: 'e2e-model', hasKey: true }
  ])
  return [
    ['ai_profiles', profiles],
    ['ai_active_profile', '默认']
  ]
}
