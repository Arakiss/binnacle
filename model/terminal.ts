// What binnacle tells the terminal it runs in, through the Program Status Protocol (OSC 7501):
// one record for the session's story and one beneath it for every agent and every background
// shell that ended, so a terminal that keeps such records (Rex does) shows on a tab, in its session
// picker and on another device what each session and each of its agents is on, without the band in
// view. The engine reports its own state on the root record and a record for each shell while it
// runs, which it drops when the shell ends; binnacle's records sit apart, under `binnacle`, never
// touch those, and keep what the engine drops: how a shell ended. In Rex each session also names
// its pane (`REX_BLOCK`) in its state file, so another session's band can bring that pane up on a
// click. Everything here is data: the hooks module writes the sequences and runs the commands.

import { t } from '../i18n'
import type { Shared } from '../types'
import { judged } from '../render/agents'
import { briefOf } from '../render/band'
import type { ShellRun } from './shells'
import { isBlock } from './fleet'
import { printable } from './printable'

export const APP = 'binnacle'

/** The record that holds the session's story; every other record of binnacle's sits beneath it. */
export const ROOT = 'binnacle'

/** Where binnacle reports: `auto` only in a terminal known to keep the records (Rex), `on` in any, `off` never. */
export type TerminalSetting = 'auto' | 'on' | 'off'

export type State = 'idle' | 'working' | 'done' | 'blocked' | 'error'

/** One record as binnacle wants it to stand. */
export type Report = { id: string; state: State; title?: string; msg?: string }

/** A background shell with the id its output file is named after. */
export type ShellRecord = { id: string; run: ShellRun }

/** The protocol's caps, in UTF-8 bytes of the decoded text. */
const TITLE_BYTES = 192
const MSG_BYTES = 2048
const SEGMENT = 32

/** One line of plain text, cut at a character so it never passes `max` bytes of UTF-8. */
export function clean(text: string, max: number): string {
  const line = printable(text.replace(/\s+/g, ' ')).trim()
  let bytes = 0
  let kept = ''
  for (const ch of line) {
    const size = new TextEncoder().encode(ch).length
    if (bytes + size > max) break
    bytes += size
    kept += ch
  }
  return kept
}

/** An id segment the protocol accepts: its own characters, at most 32 of them. */
export function segment(prefix: string, raw: string): string {
  const body = raw.replace(/[^A-Za-z0-9_.+-]/g, '')
  return `${prefix}${body}`.slice(0, SEGMENT)
}

/**
 * The records the session's facts call for at `now`. The session's own record works while a turn
 * runs and rests between turns: the engine already says when the session needs the person, so
 * binnacle's record adds the words, never a second alarm. An agent reads as its verdict: at work,
 * waiting, stalled (it needs the person: nothing will wake it) or done with its report's opening.
 */
export function reportsOf(shared: Shared, shells: readonly ShellRecord[], now: number): Report[] {
  const story = shared.story
  const ask = story?.asks?.at(-1)
  const turn = shared.turn
  if (ask === undefined && !turn) return []
  const brief = briefOf(story)
  const goal = brief?.goal || ask || turn?.doing || ''
  const isRead = brief !== undefined && brief.at >= (story?.outcomeAt ?? 0)
  const msg = turn ? brief?.now || story?.said || turn.doing || '' : (isRead ? brief.now : '') || story?.outcome || ''
  const reports: Report[] = [{ id: ROOT, state: turn ? 'working' : 'idle', title: goal, msg }]

  const runs = shells.map(s => s.run)
  for (const { agent, verdict } of judged(shared.agents, runs, now)) {
    const agentBrief = briefOf(agent.story)
    const agentGoal = agentBrief?.goal || agent.story?.asks?.at(-1) || ''
    const doing = agentBrief?.now || agent.story?.said || agent.doing?.text || agentGoal
    const state: State = verdict.state === 'working' ? 'working' : verdict.state === 'stalled' ? 'blocked' : verdict.state === 'done' ? 'done' : 'idle'
    const words = verdict.state === 'working' ? doing : [verdict.why, agentGoal].filter(Boolean).join(' · ')
    reports.push({ id: `${ROOT}/${segment('agent-', agent.id ?? agent.name)}`, state, title: agent.name, msg: words })
  }
  for (const done of shared.finished ?? []) {
    reports.push({ id: `${ROOT}/${segment('agent-', done.id)}`, state: 'done', title: done.name, msg: done.outcome })
  }
  // A running shell is the engine's to report; one that ended is news the engine no longer keeps.
  for (const { id, run } of shells) {
    if (run.state !== 'ended' || run.code === null) continue
    const ok = run.code === 0
    reports.push({ id: `${ROOT}/${segment('shell-', id)}`, state: ok ? 'done' : 'error', title: run.label, msg: ok ? t('shell.ended') : t('shell.exit', { code: run.code }) })
  }
  // An agent both judged and just finished keeps the finished record: the report is the news.
  const last = new Map(reports.map(r => [r.id, r]))
  return [...last.values()]
}

const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))

/** The OSC 7501 sequence of one report; every report repeats `app`, since each replaces its record whole. */
export function sequenceOf(report: Report | { id: string; state: 'clear' }): string {
  const pairs = [`state=${report.state}`, `id=${report.id}`, `app=${APP}`]
  if ('title' in report && report.title) {
    const title = clean(report.title, TITLE_BYTES)
    if (title !== '') pairs.push(`title=${base64(title)}`)
  }
  if ('msg' in report && report.msg) {
    const msg = clean(report.msg, MSG_BYTES)
    if (msg !== '') pairs.push(`msg=${base64(msg)}`)
  }
  return `\x1b]7501;${pairs.join(':')}\x1b\\`
}

/** What the terminal was last told, by record id: the sequence and the state it carried. */
export type Sent = ReadonlyMap<string, { sequence: string; state: State }>

/**
 * The sequences that bring the terminal from `sent` to `reports`, and what it then holds. A record
 * no longer called for is cleared, except one that says done or failed: that is news the person may
 * not have seen, and it stays until a new turn starts (`isNewTurn`), when the person is back.
 */
export function changes(sent: Sent, reports: readonly Report[], isNewTurn: boolean): { sequences: string[]; sent: Map<string, { sequence: string; state: State }> } {
  const next = new Map<string, { sequence: string; state: State }>()
  const sequences: string[] = []
  const wanted = new Set(reports.map(r => r.id))
  for (const [id, before] of sent) {
    if (wanted.has(id)) continue
    const isNews = before.state === 'done' || before.state === 'error'
    if (isNews && !isNewTurn) next.set(id, before)
    else sequences.push(sequenceOf({ id, state: 'clear' }))
  }
  for (const report of reports) {
    const sequence = sequenceOf(report)
    next.set(report.id, { sequence, state: report.state })
    if (sent.get(report.id)?.sequence !== sequence) sequences.push(sequence)
  }
  return { sequences, sent: next }
}

/**
 * The shell script that finds the terminal of the session: the first process up from the engine
 * with a terminal of its own. It prints the terminal program's name, then the device, then the
 * Rex pane the session runs in (empty outside Rex).
 */
export const FIND_TERMINAL = [
  'pid=$PPID',
  'for _ in 1 2 3 4 5 6; do',
  '  tty=$(ps -o tty= -p "$pid" 2>/dev/null | tr -d " ")',
  '  case "$tty" in ""|"?"|"??") ;; *) printf "%s\\n/dev/%s\\n%s\\n" "${TERM_PROGRAM:-}" "$tty" "${REX_BLOCK:-}"; exit 0 ;; esac',
  '  pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d " ")',
  '  [ -n "$pid" ] && [ "$pid" -gt 1 ] || break',
  'done',
  'printf "%s\\n\\n%s\\n" "${TERM_PROGRAM:-}" "${REX_BLOCK:-}"',
].join('\n')

/** The shell script that writes its first argument to the device its second names, as one write. */
export const WRITE_TERMINAL = 'case "$2" in /dev/tty*) printf "%s" "$1" > "$2" ;; esac'

/** The device the script found, when it is a terminal and the setting lets binnacle report to it. */
export function terminalOf(found: string, setting: TerminalSetting): string | null {
  if (setting === 'off') return null
  const [program = '', device = ''] = found.split('\n').map(line => line.trim())
  if (!/^\/dev\/tty[A-Za-z0-9]+$/.test(device)) return null
  if (setting === 'auto' && program !== 'rex') return null
  return device
}

/** The Rex pane the script found the session in; null outside Rex. */
export function rexBlockOf(found: string): string | null {
  const [program = '', , block = ''] = found.split('\n').map(line => line.trim())
  return program === 'rex' && isBlock(block) ? block : null
}

/** Where a pane sits, from `rex block inspect --json`: its session and its window. */
export type Place = { session: string; window: string }

export function placeOf(inspectJson: string): Place | null {
  try {
    const found = JSON.parse(inspectJson) as { session_id?: unknown; block?: { window_id?: unknown } }
    const session = found.session_id
    const window = found.block?.window_id
    return typeof session === 'string' && typeof window === 'string' ? { session, window } : null
  } catch {
    return null
  }
}

/**
 * The Rex apps that show the session `session` (`rex client ls --json`): the ones the person looks
 * at this session through, so the jump lands where they look and not on another device.
 */
export function appsShowing(clientsJson: string, session: string): string[] {
  try {
    const { clients } = JSON.parse(clientsJson) as { clients?: { client_id?: unknown; info?: { kind?: unknown }; session_ids?: unknown }[] }
    return (clients ?? []).flatMap(c => (c.info?.kind === 'app' && typeof c.client_id === 'string' && Array.isArray(c.session_ids) && c.session_ids.includes(session) ? [c.client_id] : []))
  } catch {
    return []
  }
}
