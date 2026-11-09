/** `douxia help [command]` + top-level --help text. */
import type { ParsedArgs } from '../args'
import type { CliIo } from '../output'
import { CliError, emitError, emitResult } from '../output'

const TOP_HELP = `douxia — DouXia CLI (headless wrapper of the GUI)

Usage:
  douxia <command> [sub-action] [options]

Commands:
  list        List conversations (filters: vendor/group/tag/keyword/date)
  export      Export conversations to Markdown/HTML files
  aggregate   Alias of export (same options)
  import      Headless import from AI chat platforms (Playwright)
  cleanup     Report / expire / purge conversations
  tags        list (default) | export tags
  cards       list (default) | export knowledge cards
  notes       generate | list (default) | config knowledge notes
  auth        status | login | import | logout platform auth state
  license     status (default) LianXia license + feature gate diagnostic (read-only)
  help        Show this help (douxia help <command> for details)

Global options:
  --json              Emit a single JSON envelope on stdout
  --db <path>         Database file (default: config-dir douxia.db,
                      env DOUXIA_DB_PATH; same file as the GUI)
  -h, --help          Show help

Exit codes: 0 success · 1 runtime error · 2 usage error · 3 license gate blocked (license status)

Examples:
  douxia list --vendor doubao --json
  douxia export --ids a1b2,c3d4 --format md --out ./out
  douxia export --vendor doubao --format md
  douxia import --vendor all --limit 20 --json
  douxia notes generate --ids <id1,id2> --format folder
  douxia cleanup --expire 30 --dry-run
  douxia auth login --vendor doubao`

const EXPORT_HELP = `douxia export (alias: aggregate) — export conversations to files

Selection (at least one):
  --ids <id[,id...]>    Conversation ids to export
  --vendor <name|all>   Export every conversation of the vendor(s)

Options:
  --format <md|html>    Output format (default md)
  --out <dir>           Output directory (default: ./douxia-export)
  --stdout              Print to stdout instead of files (single id only)`

const COMMAND_HELP: Record<string, string> = {
  list: `douxia list — list conversations

Options:
  --vendor <name|all>   Filter by vendor (doubao|yuanbao|deepseek|gpt)
  --group <name>        Filter by platform group
  --tag <id[,id...]>    Filter by tag id(s)
  --keyword <text>      Full-text search (FTS5) over message content
  --status <s>          active|archived|deleted (default: not deleted)
  --from <date>         created_at lower bound (YYYY-MM-DD)
  --to <date>           created_at upper bound (YYYY-MM-DD)
  --page <n>            Page number (default 1)
  --page-size <n>       Page size (default 20)`,
  export: EXPORT_HELP,
  aggregate: EXPORT_HELP,
  import: `douxia import — headless import via Playwright (requires login state)

Options:
  --vendor <name|all>   Vendors to import (default all)
  --limit <n>           Max conversations per vendor
  --groups              Also sync platform group membership (default on)
  --no-groups           Skip group sync
  --settle-ms <n>       Page settle time after navigation (default 1500)
  --retries <n>         Retries per conversation on empty scrape (default 1)
  --headed              Show the browser window
  --page-console        Forward page console errors/warnings to stderr
  --storage-state <f>   Override auth state file (default: <config>/cli-auth/<vendor>.json)

Auth: douxia auth login --vendor <name> first, or --storage-state with a
Playwright storageState JSON ({cookies, origins}).`,
  cleanup: `douxia cleanup — report / expire / purge

Options (default: report only, no changes):
  --expire <days>       Permanently delete conversations deleted more than
                        <days> days ago (GUI convention: 30)
  --purge-deleted       Permanently delete ALL soft-deleted conversations
  --dry-run             Count only, do not modify the database`,
  tags: `douxia tags [list|export]

  list     (default) list tags with counts
  export   write tags to JSON (or CSV) file
    --format <json|csv>  (default json)
    --out <file>         Output file (default ./tags-export.json)`,
  cards: `douxia cards [list|export]

  list     (default) list knowledge cards (paginated)
  export   write each card as a Markdown file
    --out <dir>          Output directory (default ./cards-export)
    --page/--page-size   Pagination for list`,
  notes: `douxia notes [generate|list|config]

  list     (default) list generated knowledge notes
    --page <n>           Page number (default 1)
    --page-size <n>      Rows per page (default 20)
  generate turn conversations into a Markdown knowledge note
    --ids <id[,id...]>   Conversation ids (required)
    --format <fmt>       auto|brief|single|folder (default auto)
    --out <dir>          Override the note folder for this run
  config   show note settings, or set one
    --set <key>=<value>  note_local_folder|note_repo_url|note_default_format
                         |note_git_auto_push|note_subdir_by_topic`,
  auth: `douxia auth [status|login|import|logout]

  status   (default) show auth state per vendor
  login    Open a headed browser; saves state after you log in
    --vendor <name>      Vendor (required)
    --timeout <sec>      Max wait for login (default 300)
  import   Import an existing Playwright storageState file
    --vendor <name>      Vendor (required)
    --from <file>        Source storageState JSON (required)
  logout   Delete saved auth state
    --vendor <name|all>  (default all)`,
  license: `douxia license status — read-only LianXia license + feature gate diagnostic

  status   (default) print the same snapshot the GUI reads: the offline license
           view (status / verified / offlineGrace / expiry) and the unified
           {allowed, enforced} gate, plus the provisioning state of the config.
           Read-only: no network, no writes.
Exit code 3 when the gate blocks core features (allowed=false).`
}

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const topic = args.positionals[0] || args.action
  const text = topic ? COMMAND_HELP[topic] : TOP_HELP
  if (topic && !text) {
    return emitError(io, json, 'help', new CliError('USAGE', `unknown help topic "${topic}" (known: ${Object.keys(COMMAND_HELP).join(', ')})`))
  }
  emitResult(io, json, 'help', { topic: topic || null, text }, () => text)
  return 0
}

export function topHelp(): string {
  return TOP_HELP
}
