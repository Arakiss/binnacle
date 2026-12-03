import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, PluginOptions, Register } from 'claude-code'

import { DEFAULT_LANGUAGE, dictionaryFrom, language, t, tn, useLanguage } from '../i18n'
import { DICTIONARIES } from '../i18n/dictionaries'

import * as act from '../model/activity'
import { briefsFrom, evidenceOf, isDue, printOf, promptOf, READ_TIMEOUT_MS, READER, REPLY_TOKENS, systemOf } from '../model/digest'
import { FRESH_MS, mateFrom, sessionOf } from '../model/fleet'
import { BEAT_MS, shareOf } from '../model/shared'
import * as st from '../model/story'
import { shellAdded, shellFrom, shellStopped, SHELLS_MAX } from '../model/shells'
import { ciFrom, gitFrom, loopsFrom, observed, offsetFrom, peersFrom, prFrom, remember } from '../model/signals'
import { bandLines, budgetNotices, MAIN, noticesOf, PALETTE, THEME, type Action, type GaugePart, type Live, type PeerRows, type SpinnerPart } from '../render/band'
import { createBandView } from '../render/band-view'
import { bashRow, resultView } from '../render/bash-row'
import { gaugeCells } from '../render/gauge'
import { prettyModel } from '../render/format'
import { paneLines, type PaneInput } from '../render/pane'
import { statusLines, type Status } from '../render/status'
import { plainText, type Tone } from '../render/text'
import type { Activity, Mate, Meter, Mode, Shared, Shell, Snapshot } from '../types'
import { hasQueued, queuedNote, stopRefusal } from '../model/liveness'
import { appsShowing, changes, FIND_TERMINAL, placeOf, reportsOf, rexBlockOf, terminalOf, WRITE_TERMINAL, type Sent, type TerminalSetting } from '../model/terminal'
import { runsOf, subagentStop, teammateIdle, watch } from './watch'

const PANE = 'binnacle'

/** The pinned status line is one line; its parts are laid out as for a wide terminal and joined. */
const STATUS_COLUMNS = 400
const STATUS_JOIN = '   '

/** Empty rows above and below the band. */
const BAND_PAD = 1

const snapshot = atom({ plugin: 'binnacle', key: 'snapshot' } as const, null)
const git = atom({ plugin: 'binnacle', key: 'git' } as const, null)
const ci = atom({ plugin: 'binnacle', key: 'ci' } as const, null)
const pr = atom({ plugin: 'binnacle', key: 'pr' } as const, null)
const peers = atom({ plugin: 'binnacle', key: 'peers' } as const, [])
const loops = atom({ plugin: 'binnacle', key: 'loops' } as const, [])
const history = atom({ plugin: 'binnacle', key: 'history' } as const, {})
const readings = atom({ plugin: 'binnacle', key: 'readings' } as const, {})
const mode = atom({ plugin: 'binnacle', key: 'mode' } as const, 'full')
const activity = atom({ plugin: 'binnacle', key: 'activity' } as const, act.EMPTY)
const shells = atom({ plugin: 'binnacle', key: 'shells' } as const, [])
const band = atom({ plugin: 'binnacle', key: 'band' } as const, true)
const tz = atom({ plugin: 'binnacle', key: 'tz' } as const, 0)
const wake = atom({ plugin: 'binnacle', key: 'wake' } as const, true)
const digest = atom({ plugin: 'binnacle', key: 'digest' } as const, true)
const mates = atom({ plugin: 'binnacle', key: 'mates' } as const, [])
const peersOpen = atom({ plugin: 'binnacle', key: 'peersOpen' } as const, false)

/** The options the user set in the plugin's settings; `register` reads them on every load. */
type Settings = { language: string; peersCommand: string[]; peerRows: PeerRows; watchCodexLoops: boolean; hideModeHint: boolean; pinStatusLine: boolean; bashRows: boolean; terminalStatus: TerminalSetting }

/** A language name safe to read as a file under i18n/: "en", "es", "pt-BR". */
const LANGUAGE_NAME = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/

/** The options as `register` receives them, each checked; a wrong one reads as its default. */
export function settingsOf(options: PluginOptions | undefined): Settings {
  const text = (key: string) => (typeof options?.[key] === 'string' ? (options[key] as string).trim() : '')
  const chosen = text('language')
  const rows = text('peerRows')
  const status = text('terminalStatus')
  return {
    language: LANGUAGE_NAME.test(chosen) ? chosen : DEFAULT_LANGUAGE,
    // A command and its arguments split on spaces, run without a shell.
    peersCommand: text('peersCommand').split(/\s+/).filter(Boolean),
    // Only the other sessions in this repo get a row unless asked: the rest are a count in the foot.
    peerRows: rows === 'all' || rows === 'off' ? rows : 'here',
    watchCodexLoops: options?.watchCodexLoops === true,
    hideModeHint: options?.hideModeHint === true,
    // On unless turned off: the summary under the prompt is how binnacle shows with the band off.
    pinStatusLine: options?.pinStatusLine !== false,
    // On unless turned off: Bash rows read by purpose, and the model is asked for those purposes.
    bashRows: options?.bashRows !== false,
    // Told to the terminal only where it keeps such records (Rex) unless asked: on, or off.
    terminalStatus: status === 'on' || status === 'off' ? status : 'auto',
  }
}

let settings: Settings = settingsOf(undefined)

// The module's own bookkeeping. A reload starts it over; the values above are the host's and stay.
let cwd = ''
let queue: Promise<unknown> = Promise.resolve()
let isDirty = true
let isGitStale = false
let isCiStale = false
let isGitBusy = false
let hasUnnamedAgents = false
const knownAgents = new Set<string>()
let published = ''

/** The terminal device binnacle reports to, once found; null where it does not report. */
let terminal: string | null = null
/** The Rex pane the session runs in, once found; null outside Rex. */
let rexBlock: string | null = null
/** What the terminal was last told, and the turn it was told in. */
let told: Sent = new Map()
let toldTurn: number | null = null
let isTelling = false
/** The effort the main loop's last request asked for, as the band's pill shows it. */
let effort: string | undefined
/** When the session started, from the engine's usage. */
let sessionStartedAt: number | undefined
/** The alerts already announced; null until the first look, which only takes note of what is there. */
let announced: Set<string> | null = null
let lastChimeAt = 0
/** Whether the band drew the HUD last time the engine asked; the status line keeps quiet while it does. */
let isBandDrawn = false
/** Whether the band's last drawing had a row for a background shell. */
let hasBandShells = false
/** What each loop thinks at this moment, by loop; a step's thinking lives here until the step ends. */
let live: Record<string, Live> = {}
/** Whether `live` changed since the band last drew. */
let isLiveStale = false
/** The readings asked of the small model: when the last was asked and of what, and each of the last hour. */
let readAt: number | undefined
let readPrint: string | undefined
let readTimes: number[] = []
let isReading = false

/** The most of a step's thinking kept while it streams: enough for its newest sentence. */
const THINKING_KEPT = 400

/** A loop's step thinks: the band shows the newest of it at its next tick. */
function thinks(key: string, thinking: string): void {
  live = { ...live, [key]: { thinking: st.tail(thinking) } }
  isLiveStale = true
}

/** A loop's step ended: what it thought is no longer what it does. */
function hush(key: string): void {
  if (!(key in live)) return
  const { [key]: _gone, ...rest } = live
  live = rest
  isLiveStale = true
}

/** Background work never surfaces as a failure: the HUD shows less, the session goes on. */
function quietly(work: Promise<unknown>): void {
  work.catch(() => undefined)
}

/**
 * Finds the session's terminal, when the setting lets binnacle report to it (model/terminal.ts),
 * and the Rex pane it runs in, which its state file names for the other sessions' bands.
 */
async function findTerminal($: Engine): Promise<void> {
  if (settings.terminalStatus === 'off') return
  const found = await $.process.run(['/bin/sh', '-c', FIND_TERMINAL], { timeoutMs: 3000 })
  if (found.exitCode !== 0) return
  terminal = terminalOf(found.stdout, settings.terminalStatus)
  rexBlock = rexBlockOf(found.stdout)
  isDirty = true
}

/**
 * Brings up another session's Rex pane: focused in its window, and that window shown by each Rex
 * app that shows this session, so it comes up where the person is looking (with Rex's Remote
 * Control on; without it the pane is still focused for the next look). Every value goes to `rex` as
 * an argument of its own.
 */
async function jumpTo($: Engine, block: string): Promise<void> {
  if (rexBlock === null) return
  const rex = (...argv: string[]) => $.process.run(['rex', ...argv], { timeoutMs: 5000 })
  const why = (ran: { stderr: string }) => ran.stderr.trim().split('\n')[0] || 'rex'
  const there = await rex('block', 'inspect', '-s', block, block, '--json')
  const place = there.exitCode === 0 ? placeOf(there.stdout) : null
  if (place === null) throw new Error(why(there))
  const focused = await rex('block', 'focus', '-s', block, block)
  if (focused.exitCode !== 0) throw new Error(why(focused))
  const here = await rex('block', 'inspect', '-s', rexBlock, rexBlock, '--json')
  const own = here.exitCode === 0 ? placeOf(here.stdout) : null
  if (own === null || own.session === place.session) return
  const clients = await rex('client', 'ls', '--json')
  for (const app of clients.exitCode === 0 ? appsShowing(clients.stdout, own.session) : []) {
    const shown = await rex('-C', app, 'do', 'session.select', `session_id=${place.session}`, `window_id=${place.window}`)
    if (shown.exitCode !== 0) throw new Error(why(shown))
  }
}

/** Writes sequences to the session's terminal in one write; a write that fails stops the reports. */
async function tellTerminal($: Engine, sequences: readonly string[]): Promise<void> {
  if (terminal === null || sequences.length === 0) return
  const wrote = await $.process.run(['/bin/sh', '-c', WRITE_TERMINAL, 'binnacle', sequences.join(''), terminal], { timeoutMs: 3000 })
  if (wrote.exitCode !== 0) terminal = null
}

/** Brings the terminal's records of this session up to date: only what changed is written. */
async function reportToTerminal($: Engine): Promise<void> {
  if (terminal === null || isTelling) return
  isTelling = true
  try {
    const now = await $.clock.now()
    const shared = await sharedNow($, now)
    const list = await read($, shells)
    const runs = await runsOf($, list)
    const records = list.flatMap((shell, i) => {
      const run = runs[i]
      return run === undefined ? [] : [{ id: shell.id, run }]
    })
    const turnAt = shared.turn?.startedAt ?? null
    const isNewTurn = turnAt !== null && turnAt !== toldTurn
    if (turnAt !== null) toldTurn = turnAt
    const next = changes(told, reportsOf(shared, records, now), isNewTurn)
    await tellTerminal($, next.sequences)
    told = next.sent
  } finally {
    isTelling = false
  }
}

/**
 * Runs bookkeeping in order, one task at a time: a hook queues and returns, so no tool call,
 * step or prompt ever waits on the HUD.
 */
function enqueue(task: () => Promise<unknown>): void {
  queue = queue
    .then(task)
    .then(() => {
      isDirty = true
    })
    .catch(() => undefined)
}

/** Applies a reducer to the activity at the time `at` resolves to (now, when left out). */
function record($: Engine, reduce: (a: Activity, at: number) => Activity, at?: Promise<number>): void {
  enqueue(async () => {
    const when = await (at ?? $.clock.now())
    await update($, activity, a => reduce(a, when))
  })
}

async function refreshGit($: Engine): Promise<void> {
  if (isGitBusy) return
  isGitBusy = true
  isGitStale = false
  try {
    cwd = await $.session.cwd()
    const status = await $.process.run(['git', 'status', '--porcelain=v2', '--branch'], { cwd, timeoutMs: 3000 })
    const top = status.exitCode === 0 ? await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 3000 }) : null
    const next = top === null || top.exitCode !== 0 ? null : gitFrom(status.stdout, top.stdout.trim())
    await update($, git, () => next)
  } catch {
    await update($, git, () => null)
  } finally {
    isGitBusy = false
    isDirty = true
  }
}

// Each source fails quiet: a command that cannot run hides its signal instead of breaking the HUD.
async function refreshPeers($: Engine): Promise<void> {
  const argv = settings.peersCommand
  if (argv.length === 0) return
  try {
    const ran = await $.process.run(argv, { timeoutMs: 5000 })
    const next = ran.exitCode === 0 ? peersFrom(ran.stdout, await $.session.id()) : []
    await update($, peers, () => next)
  } catch {
    await update($, peers, () => [])
  }
  isDirty = true
}

async function refreshCi($: Engine): Promise<void> {
  isCiStale = false
  try {
    const where = { cwd: await $.session.cwd(), timeoutMs: 15_000 }
    // gh exits non-zero while checks run or fail, and still prints them.
    const [checks, view] = await Promise.all([
      $.process.run(['gh', 'pr', 'checks', '--json', 'bucket'], where),
      $.process.run(['gh', 'pr', 'view', '--json', 'number,reviewDecision,url'], where),
    ])
    const nextCi = ciFrom(checks.stdout)
    const nextPr = view.exitCode === 0 ? prFrom(view.stdout) : null
    await update($, ci, () => nextCi)
    await update($, pr, () => nextPr)
  } catch {
    await update($, ci, () => null)
    await update($, pr, () => null)
  }
  isDirty = true
}

async function refreshLoops($: Engine): Promise<void> {
  if (!settings.watchCodexLoops) return
  try {
    const ran = await $.process.run(['ps', '-Ao', 'pid=,ppid=,command='], { timeoutMs: 3000 })
    const next = ran.exitCode === 0 ? loopsFrom(ran.stdout) : []
    await update($, loops, () => next)
  } catch {
    await update($, loops, () => [])
  }
  isDirty = true
}

async function refreshTz($: Engine): Promise<void> {
  try {
    const ran = await $.process.run(['date', '+%z'], { timeoutMs: 3000 })
    const offset = ran.exitCode === 0 ? offsetFrom(ran.stdout) : null
    if (offset !== null) await update($, tz, () => offset)
  } catch {
    // The pane keeps the last offset it read.
  }
}

// Events alone cannot end an agent whose turn.complete never comes; the live list can.
async function reconcileAgents($: Engine): Promise<void> {
  if (!hasUnnamedAgents && act.activeAgents(await read($, activity)).length === 0) return
  hasUnnamedAgents = false
  let listed: act.Listed[] | null
  try {
    listed = await $.agent.list()
  } catch {
    listed = null
  }
  const now = await $.clock.now()
  await update($, activity, a => act.agentsReconciled(a, listed, now))
  isDirty = true
}

async function recordLimits($: Engine, limits: Meter[]): Promise<void> {
  const now = await $.clock.now()
  await update($, history, before => {
    const next = { ...before }
    for (const limit of limits) next[limit.kind] = remember(before[limit.kind] ?? [], now, limit.percent)
    return next
  })
}

/** Every measure is a reading of the windows, moved or not: tools/quota.ts says how old it is. */
async function recordReadings($: Engine, limits: Meter[]): Promise<void> {
  const now = await $.clock.now()
  await update($, readings, before => observed(before, limits, now))
}

function snapshotOf(e: { context: { percent?: number; tokens?: number; window: number }; rateLimits: readonly { kind: string; percentUsed: number; resetsAt?: string }[]; cost?: { usd: number } }): Snapshot {
  return {
    percent: e.context.percent,
    tokens: e.context.tokens,
    window: e.context.window,
    limits: e.rateLimits.map(r => ({ kind: r.kind, percent: r.percentUsed, resetsAt: r.resetsAt === undefined ? undefined : Date.parse(r.resetsAt) })),
    usd: e.cost?.usd,
  }
}

/** What the status line and the band both draw from, as the session's values stand at `now`. */
async function sharedNow($: Engine, now: number): Promise<Shared> {
  return shareOf({
    now,
    mode: await read($, mode),
    activity: await read($, activity),
    git: await read($, git),
    ci: await read($, ci),
    peers: await read($, peers),
    loops: (await read($, loops)).length,
    history: await read($, history),
    readings: await read($, readings),
    shells: await read($, shells),
    language: language(),
    band: isBandDrawn && (await read($, band)),
    beats: true,
    rexBlock,
  })
}

// tools/liveness.ts, tools/statusline.ts and tools/quota.ts read this file; it is written only when its content changed.
async function publish($: Engine): Promise<void> {
  isDirty = false
  const body = JSON.stringify(await sharedNow($, await $.clock.now()))
  if (body === published) return
  published = body
  await $.fs.write(`${$.plugin.root}/state/${await $.session.id()}.json`, body)
}

/**
 * Has the small model read the work into clauses when a reading is due (model/digest.ts says
 * when). The brief is stamped with the time its evidence was gathered, so a request that arrives
 * while the model reads is not taken as read. A reading that fails is not asked again until the
 * evidence moves.
 */
async function readWork($: Engine): Promise<void> {
  if (isReading || !(await read($, digest))) return
  const a = await read($, activity)
  const evidence = evidenceOf(a)
  const now = await $.clock.now()
  if (!isDue(a, evidence, { now, lastAt: readAt, lastPrint: readPrint, recent: readTimes, isReading })) return
  isReading = true
  readAt = now
  readPrint = printOf(evidence)
  readTimes = [...readTimes.filter(t => now - t < 3_600_000), now]
  try {
    const reply = await $.model.complete({ model: READER, system: systemOf(language()), prompt: promptOf(evidence), maxTokens: REPLY_TOKENS, effort: 'low', timeoutMs: READ_TIMEOUT_MS })
    const briefs = reply.isAnswered ? briefsFrom(reply.text, evidence) : null
    if (briefs === null) return
    await update($, activity, before => st.briefed(before, briefs, now))
    isDirty = true
    $.ui.invalidate('ui.render')
  } finally {
    isReading = false
  }
}

/** The most state files read at one look. */
const MATES_READ_MAX = 12

/** The other sessions that run binnacle: every fresh state file but this session's own, read. */
async function refreshMates($: Engine): Promise<void> {
  try {
    const dir = `${$.plugin.root}/state`
    if (!(await $.fs.exists(dir))) return
    const now = await $.clock.now()
    const self = await $.session.id()
    const fresh = (await $.fs.list(dir)).filter(entry => entry.kind === 'file' && !entry.isLink && now - entry.mtimeMs <= FRESH_MS).slice(0, MATES_READ_MAX)
    const next: Mate[] = []
    for (const entry of fresh) {
      const session = sessionOf(entry.name)
      if (session === null || session === self) continue
      const body = await $.fs.read(`${dir}/${entry.name}`)
      const mate = typeof body === 'string' ? mateFrom(session, body, entry.mtimeMs) : null
      if (mate !== null) next.push(mate)
    }
    if (JSON.stringify(next) !== JSON.stringify(await read($, mates))) await update($, mates, () => next)
  } catch {
    // A folder that cannot be listed shows no other session; this one goes on.
  }
}

let pinned: string | undefined

/**
 * The status line binnacle pins under the prompt while the band is off or cannot draw: the same
 * words, on one line. Cleared while the band draws, by `/binnacle line hidden`, and for good with
 * the `pinStatusLine` option off, where settings.json runs tools/statusline.ts instead.
 */
async function pinStatus($: Engine): Promise<void> {
  let text: string | undefined
  if (!isBandDrawn && settings.pinStatusLine) {
    const now = await $.clock.now()
    const s = await read($, snapshot)
    const status: Status = {
      model: prettyModel(await $.session.model().catch(() => ''), 'Claude'),
      context: s?.percent === undefined ? undefined : { percent: s.percent, tokens: s.tokens, window: s.window },
      limits: s?.limits ?? [],
      usd: s?.usd,
    }
    const lines = statusLines(status, await sharedNow($, now), now, STATUS_COLUMNS, await read($, tz), await runsOf($, await read($, shells)))
    text = lines.length === 0 ? undefined : lines.map(plainText).join(STATUS_JOIN)
  }
  if (text === pinned) return
  pinned = text
  $.ui.status(text)
}

/** Ids of the listed shells that ended; read only when the list is full and something must go. */
async function finishedShells($: Engine, list: readonly Shell[]): Promise<Set<string>> {
  const runs = await runsOf($, list)
  return new Set(list.filter((_, i) => runs[i]?.state === 'ended').map(shell => shell.id))
}

function recordShell($: Engine, args: Record<string, unknown>, text: string, startedAt: Promise<number>, agentId?: string): void {
  enqueue(async () => {
    const shell = shellFrom(args, text, await startedAt, agentId)
    if (shell === null) return
    const list = await read($, shells)
    const ended = list.length >= SHELLS_MAX ? await finishedShells($, list) : new Set<string>()
    await update($, shells, before => shellAdded(before, shell, s => ended.has(s.id)))
  })
}

const STOPPERS = new Set(['TaskStop', 'KillShell', 'KillBash'])

const STALE_MS = 7 * 24 * 3_600_000

// A session that ended leaves its state file behind; a week without a write marks it dead.
// $.fs has no delete, so rm runs without a shell on the listed regular files alone.
async function pruneState($: Engine): Promise<void> {
  try {
    const dir = `${$.plugin.root}/state`
    if (!(await $.fs.exists(dir))) return
    const cutoff = (await $.clock.now()) - STALE_MS
    const stale = (await $.fs.list(dir))
      .filter(entry => entry.kind === 'file' && !entry.isLink && entry.name.endsWith('.json') && entry.mtimeMs < cutoff)
      .map(entry => `${dir}/${entry.name}`)
    if (stale.length > 0) await $.process.run(['/bin/rm', '-f', '--', ...stale], { timeoutMs: 3000 })
  } catch {
    // Housekeeping never blocks the session.
  }
}

/**
 * Records whether the band draws the HUD; the pinned status line follows at the next tick, and
 * tools/statusline.ts at the next publish.
 */
function bandDrawn(isDrawn: boolean): void {
  if (isDrawn === isBandDrawn) return
  isBandDrawn = isDrawn
  if (!isDrawn) hasBandShells = false
  isDirty = true
}

async function isPaneOpen($: Engine): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === PANE)
}

/** Opens the /binnacle pane, or closes it when it is open; says which. */
async function togglePane($: Engine): Promise<string> {
  if (await isPaneOpen($)) {
    await $.ui.close({ id: PANE })
    return t('command.paneClosed')
  }
  const opened = await $.ui.open({ id: PANE, title: 'binnacle' })
  return opened.isPlaced ? t('command.paneOpened') : t('command.paneWaits')
}

/** Rows every other session, wherever it works, or folds the ones elsewhere back into the foot's count. */
async function togglePeers($: Engine): Promise<void> {
  await update($, peersOpen, isOpen => !isOpen)
  $.ui.invalidate('ui.render')
}

/** Ends the orphaned codex wrapper loops the HUD reports, after reading them fresh; says how it went. */
async function reapLoops($: Engine): Promise<string> {
  await refreshLoops($)
  const pids = await read($, loops)
  if (pids.length === 0) return t('command.noLoops')
  const ran = await $.process.run(['kill', ...pids.map(String)], { timeoutMs: 3000 })
  await refreshLoops($)
  const left = (await read($, loops)).length
  return ran.exitCode === 0 && left === 0 ? t('command.loopsReaped', { n: pids.length }) : t('command.loopsLeft', { code: ran.exitCode ?? '?', n: left })
}

/** A chime at most this often, however many alerts arrive. */
const CHIME_MS = 60_000

/**
 * Says each alert once, when it first appears: a toast with its words, and a chime when it is red.
 * The first look after a load only takes note, so a reload never repeats what was already said.
 */
async function announce($: Engine): Promise<void> {
  const now = await $.clock.now()
  const shared = await sharedNow($, now)
  const runs = await runsOf($, await read($, shells))
  const notices = [...noticesOf(shared, now, runs), ...budgetNotices(await read($, snapshot), shared, now)]
  const keys = new Set(notices.map(n => n.key))
  const fresh = announced === null ? [] : notices.filter(n => !announced?.has(n.key))
  announced = keys
  if (fresh.length === 0) return
  $.ui.toast(fresh.map(n => `⚠ ${n.long}`).join(' · '), { timeoutMs: 8000 })
  if (fresh.some(n => n.tone === 'bad') && now - lastChimeAt >= CHIME_MS) {
    lastChimeAt = now
    quietly($.audio.play({ asset: 'sounds/alert.wav' }))
  }
}

/**
 * Whether `word`, as typed after /binnacle, is one of the English `words` or one of the words the
 * active dictionary gives for it (`said`, alternatives split by `|`: "línea|linea"). English always
 * works, so a habit or a README example keeps working whatever the language.
 */
function isWord(word: string, words: readonly string[], said: string): boolean {
  return words.includes(word) || said.toLowerCase().split('|').some(alternative => alternative.trim() === word)
}

/** The status line's mode a word names: "full", "compact", "hidden", or the active language's. */
function modeOf(word: string): Mode | undefined {
  if (isWord(word, ['full'], t('command.word.full'))) return 'full'
  if (isWord(word, ['compact'], t('command.word.compact'))) return 'compact'
  if (isWord(word, ['hidden'], t('command.word.hidden'))) return 'hidden'
  return undefined
}

/** The switch a word names: "on"/"yes", "off"/"no", or the active language's. */
function switchOf(word: string): boolean | undefined {
  if (isWord(word, ['on', 'yes'], t('command.word.on'))) return true
  if (isWord(word, ['off', 'no'], t('command.word.off'))) return false
  return undefined
}

/** The command's own words, in the active language. */
const help = () => t('command.help')

/** Loads `language`: the built-in dictionary at once, then its JSON on disk over it, when it reads. */
async function loadLanguage($: Engine, chosen: string): Promise<void> {
  useLanguage(chosen)
  try {
    const text = await $.fs.read(`${$.plugin.root}/i18n/${chosen}.json`)
    const dictionary = typeof text === 'string' ? dictionaryFrom(JSON.parse(text)) : null
    if (dictionary !== null) useLanguage(chosen, dictionary)
  } catch {
    // No file, or one that does not parse: the built-in words stand.
  }
}

/** The languages Claude Code's own `language` setting names in full, as dictionary names. */
const NAMED_LANGUAGES: Record<string, string> = { english: 'en', spanish: 'es', español: 'es', espanol: 'es', castellano: 'es' }

/**
 * The language binnacle speaks: the one its `language` option names; left at its default, the one
 * Claude Code itself is set to speak (`language` in settings.json), when binnacle has its dictionary.
 */
async function spokenLanguage($: Engine): Promise<string> {
  if (settings.language !== DEFAULT_LANGUAGE) return settings.language
  try {
    const said = await $.settings.read({ key: 'language' })
    const name = typeof said === 'string' ? said.trim().toLowerCase() : ''
    const code = NAMED_LANGUAGES[name] ?? name
    return LANGUAGE_NAME.test(code) && code in DICTIONARIES ? code : DEFAULT_LANGUAGE
  } catch {
    return DEFAULT_LANGUAGE
  }
}

/** A string field of a tool's arguments, whichever tool table the build laid. */
/** The agent a SendMessage `to` names, by name, id or team address; undefined when none does. */
async function addressed($: Engine, to: string): Promise<act.Listed | undefined> {
  if (to === '') return undefined
  try {
    const listed = await $.agent.list()
    return listed.find(info => info.name === to || info.id === to || info.teammateId === to || info.teammateId?.startsWith(`${to}@`) === true)
  } catch {
    return undefined
  }
}

function argument(e: object, key: string): string {
  const value = (e as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : ''
}

export const register: Register = (on, options) => {
  settings = settingsOf(options)
  useLanguage(settings.language)

  on('session.start', async ($, e, next) => {
    await loadLanguage($, await spokenLanguage($))
    quietly(pruneState($))
    quietly(findTerminal($))
    await $.command.register({ name: 'binnacle', description: help() })

    const usage = await $.session.usage()
    sessionStartedAt = usage.startedAt
    const measured = snapshotOf(usage)
    await update($, snapshot, () => measured)
    await recordLimits($, measured.limits)
    await recordReadings($, measured.limits)

    // Every source reads after the session is ready, one after another, never in front of it.
    quietly(
      refreshTz($)
        .then(() => refreshGit($))
        .then(() => refreshPeers($))
        .then(() => refreshLoops($))
        .then(() => refreshCi($)),
    )

    let tick = 0
    $.clock.every(1000, () => {
      tick += 1
      if (isGitStale) quietly(refreshGit($))
      if (tick % 10 === 0) quietly(refreshPeers($).then(() => refreshLoops($)).then(() => refreshMates($)))
      if (tick % 5 === 0) quietly(readWork($))
      // The state file beats while the session lives: its age is how other sessions tell.
      if (tick % (BEAT_MS / 1000) === 0) isDirty = true
      if (tick % 120 === 0 || isCiStale) quietly(refreshCi($))
      if (tick % 3600 === 0) quietly(refreshTz($))
      if (tick % 5 === 0) quietly(reconcileAgents($).then(() => watch($)).then(() => announce($)))
      // The pane says "3 min", the band "40 s": a redraw now and then keeps the clock words true.
      if (isBandDrawn && (tick % 5 === 0 || isLiveStale)) $.ui.invalidate('ui.render')
      else if (tick % 15 === 0) quietly(isPaneOpen($).then(isOpen => isOpen && $.ui.invalidate('ui.render')))
      if (isDirty) quietly(publish($))
      if (tick % 5 === 0) quietly(pinStatus($))
      if (tick % 2 === 0) quietly(reportToTerminal($))
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const measured = snapshotOf(e)
    await update($, snapshot, () => measured)
    if (e.changed.includes('rateLimits')) await recordLimits($, measured.limits)
    await recordReadings($, measured.limits)
    isDirty = true
    return next(e)
  })

  on('command.run', { command: 'binnacle' }, async ($, e) => {
    const words = e.args.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const [first = '', second = ''] = words

    if (first === '' || first === 'panel') return { text: await togglePane($) }

    // Ends the orphaned codex wrapper loops the HUD reports, after reading them fresh.
    if (first === 'reap') return { text: await reapLoops($) }

    // The band above the prompt, or the status line alone; `/binnacle band` alone flips it.
    if (isWord(first, ['band'], t('command.word.band'))) {
      const isOn = second === '' ? !(await read($, band)) : switchOf(second)
      if (isOn === undefined) return { text: help() }
      await update($, band, () => isOn)
      if (!isOn) bandDrawn(false)
      $.ui.invalidate('ui.render')
      await publish($)
      await pinStatus($)
      return { text: isOn ? t('command.bandOn') : t('command.bandOff') }
    }

    // Whether a stalled agent wakes the main loop with a note; `/binnacle wake` alone flips it.
    if (isWord(first, ['wake'], t('command.word.wake'))) {
      const isOn = second === '' ? !(await read($, wake)) : switchOf(second)
      if (isOn === undefined) return { text: help() }
      await update($, wake, () => isOn)
      return { text: isOn ? t('command.wakeOn') : t('command.wakeOff') }
    }

    // Whether the small model reads the work into a sentence; `/binnacle digest` alone flips it.
    if (isWord(first, ['digest'], t('command.word.digest'))) {
      const isOn = second === '' ? !(await read($, digest)) : switchOf(second)
      if (isOn === undefined) return { text: help() }
      await update($, digest, () => isOn)
      return { text: isOn ? t('command.digestOn') : t('command.digestOff') }
    }

    // `/binnacle line compact`, and `/binnacle compact` alike.
    const chosen = modeOf(isWord(first, ['line'], t('command.word.line')) ? second : first)
    if (chosen === undefined) return { text: help() }
    await update($, mode, () => chosen)
    await publish($)
    await pinStatus($)
    return { text: t('command.line', { mode: chosen === 'full' ? t('mode.full') : chosen === 'compact' ? t('mode.compact') : t('mode.hidden') }) }
  })

  on('turn.start', ($, e, next) => {
    const id = e.turnId
    const agentId = e.agentId
    const asked = typeof e.text === 'string' ? e.text : ''
    // What the turn opens with is what the loop was asked: the person's prompt, an agent's task.
    record($, (a, at) => st.asked(agentId === undefined ? st.turnBegan(act.turnStarted(a, id, at)) : act.agentTurnStarted(a, agentId, at), agentId, asked, at))
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const agentId = e.agentId
    if (agentId === undefined && typeof e.effort === 'string') effort = e.effort
    record($, (a, at) => act.stepTaken(a, agentId, at))
    // The step passes through untouched; its thinking is shown while it streams, and the words it
    // wrote are kept when it ends: they are the loop saying what it is about to do.
    const key = agentId ?? MAIN
    const stream = next(e)
    let thinking = ''
    try {
      for await (const chunk of stream) {
        if (chunk.kind === 'thinking') {
          thinking = `${thinking}${chunk.text}`.slice(-THINKING_KEPT)
          thinks(key, thinking)
        }
        yield chunk
      }
    } finally {
      hush(key)
    }
    const response = await stream.result
    const words = typeof response?.answer === 'string' ? response.answer : ''
    if (words.trim() !== '') record($, (a, at) => st.said(a, agentId, words, at))
    return response
  })

  on('turn.complete', ($, e, next) => {
    const agentId = e.agentId
    const hasReport = e.reason === 'answer' && e.answer !== ''
    const answer = typeof e.answer === 'string' ? e.answer : ''
    record($, (a, at) => {
      const ended = agentId === undefined ? act.turnEnded(a, at) : act.agentTurnEnded(a, agentId, at, hasReport)
      return hasReport ? st.concluded(ended, agentId, answer, at) : ended
    })
    if (agentId === undefined) isGitStale = true
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (started.agentId !== undefined) {
      const spawn = {
        id: started.agentId,
        name: e.name ?? (e.description || e.subagentType),
        type: e.subagentType,
        isBackground: e.background,
        isTeammate: e.isTeammate === true,
        ...(e.workflow?.runId ? { workflow: e.workflow.runId } : {}),
      }
      knownAgents.add(spawn.id)
      const task = typeof e.prompt === 'string' ? e.prompt : ''
      record($, (a, at) => st.asked(act.agentSpawned(a, { ...spawn, at }), spawn.id, task, at))
    }
    return started
  })

  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)

    // A stop that would throw away a message the agent has not received yet is refused once.
    if (tool === 'TaskStop') {
      const target = argument(e, 'task_id') || argument(e, 'shell_id')
      const id = (await addressed($, target))?.id ?? target
      await queue
      const run = act.activeAgents(await read($, activity)).find(r => r.id === id || r.name === target)
      if (run !== undefined && hasQueued(run) && run.stopWarnedAt !== run.queuedAt) {
        const queuedAt = run.queuedAt as number
        await update($, activity, a => act.stopWarned(a, run.id, queuedAt))
        return { deny: stopRefusal(run.name, queuedAt, await $.clock.now()) }
      }
    }
    // Read before sending: an idle agent turns running the moment the message wakes it.
    const recipient = tool === 'SendMessage' ? await addressed($, argument(e, 'to')) : undefined
    const isQueued = recipient !== undefined && recipient.status === 'running' && recipient.id !== e.agentId
    const said = act.described(e as Record<string, unknown>)
    const start = { id: e.tool_use_id, agentId: e.agentId, tool, target: act.summarize(tool, e as Record<string, unknown>, cwd), ...(said === undefined ? {} : { said }) }
    const startedAt = $.clock.now()
    const edited = act.editedFile(tool, e as Record<string, unknown>)
    const file = edited === undefined ? undefined : act.relative(edited, cwd)
    record($, (a, at) => st.called(act.callStarted(a, { ...start, at }), start.agentId, tool, at, file), startedAt)
    if (e.agentId !== undefined && !knownAgents.has(e.agentId)) {
      knownAgents.add(e.agentId)
      hasUnnamedAgents = true
    }

    const ran = await next(e)

    const endedAt = $.clock.now()
    const outcome = { deny: ran.deny, isError: ran.isError, text: ran.text }
    enqueue(async () => {
      const [at, end] = await Promise.all([startedAt, endedAt])
      await update($, activity, a => act.callEnded(a, { ...start, at, endedAt: end, ran: outcome, file }))
    })
    if (tool === 'Bash' && !ran.isError && !ran.deny) recordShell($, e as Record<string, unknown>, ran.text ?? '', startedAt, e.agentId)
    if (tool === 'Workflow' && !ran.isError && !ran.deny) {
      const launched = ran.result as { runId?: unknown; workflowName?: unknown } | undefined
      const { runId, workflowName } = launched ?? {}
      if (typeof runId === 'string' && typeof workflowName === 'string' && workflowName !== '') record($, a => act.workflowNamed(a, runId, workflowName))
    }
    const owner = e.agentId
    if (tool === 'Monitor' && owner !== undefined && !ran.isError && !ran.deny) {
      const armed = ran.result as { taskId?: unknown; timeoutMs?: unknown; persistent?: unknown } | undefined
      if (typeof armed?.taskId === 'string') {
        const taskId = armed.taskId
        const timeout = armed.persistent === true || typeof armed.timeoutMs !== 'number' || armed.timeoutMs <= 0 ? undefined : armed.timeoutMs
        record($, (a, at) => act.monitorArmed(a, owner, { id: taskId, ...(timeout === undefined ? {} : { until: at + timeout }) }, at), startedAt)
      }
    }
    const stopped = argument(e, 'task_id') || argument(e, 'shell_id')
    if (STOPPERS.has(tool) && stopped !== '') {
      enqueue(async () => {
        const at = await endedAt
        await update($, shells, list => shellStopped(list, stopped, at))
        // A stop that failed stops nobody; one that worked ends the monitor or the agent of that id.
        if (!ran.isError && ran.deny === undefined) await update($, activity, a => act.agentStopped(act.monitorStopped(a, stopped), stopped, at))
      })
    }
    if (tool === 'Bash' || edited !== undefined) isGitStale = true
    if (tool === 'Bash' && /\b(git push|gh pr)\b/.test(argument(e, 'command'))) isCiStale = true

    if (isQueued && !ran.isError && ran.deny === undefined) {
      const to = recipient
      record($, (a, at) => act.agentQueued(a, to.id, at), startedAt)
      return { ...ran, context: [...(ran.context ?? []), queuedNote(to.name ?? argument(e, 'to'))] }
    }
    return ran
  })

  // The verdict a rule, a mode or a PreToolUse hook gave: the call's result then arrives as an
  // error, and this says it was a refusal, with its reason.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    const id = e.tool_use_id
    if (verdict.decision === 'deny' && id !== undefined) {
      const reason = verdict.reason ?? (verdict.rule === undefined ? t('outcome.denied') : t('reason.rule', { rule: verdict.rule }))
      record($, a => act.checkDenied(a, id, reason))
    }
    return verdict
  })

  on('skill.prompt', async ($, e, next) => {
    const answered = await next(e)
    const name = e.skill
    record($, (a, at) => act.skillLoaded(a, name, at))
    return answered
  })

  on('session.compact', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && done.messages !== undefined) {
      const c = { trigger: e.trigger, before: done.tokensBefore, after: done.tokensAfter }
      record($, (a, at) => act.compacted(a, { ...c, at }))
    }
    return done
  })

  on('session.receive', ($, e, next) => {
    const origin = e.origin
    // Any delivery to an agent's loop wakes it, a task's notice too: it owes nobody an answer before it.
    const receiver = e.agentId
    if (receiver !== undefined) record($, (a, at) => act.agentHeard(a, receiver, at))
    // A background task's notice is this session's own news, not a message from elsewhere.
    if (origin.kind !== 'task-notification') {
      const from = 'teammate' in origin ? origin.teammate : origin.kind === 'peer' ? t('peer.other') : origin.kind
      const note = { direction: 'in' as const, who: from, text: e.text }
      record($, (a, at) => act.noted(a, { ...note, at }))
    }
    return next(e)
  })

  on('session.send', ($, e, next) => {
    const note = { direction: 'out' as const, who: e.to, text: e.text }
    record($, (a, at) => act.noted(a, { ...note, at }))
    const sender = e.agentId
    if (sender !== undefined) record($, (a, at) => act.agentSent(a, sender, note.who, at))
    return next(e)
  })

  // A teammate about to idle with nothing to wake it is sent back once with what to do; the
  // settings' own hooks answer first, and a block of theirs stands.
  on('classic.TeammateIdle', async ($, e, next) => {
    const answered = await next(e)
    const agentId = e.agent_id
    if (answered.block !== undefined || agentId === undefined) return answered
    await queue
    const text = await teammateIdle($, agentId)
    return text === null ? answered : { ...answered, block: text }
  })

  // A subagent about to end with its own shells running is held once: their end will not wake it.
  on('classic.SubagentStop', async ($, e, next) => {
    const answered = await next(e)
    if (answered.block !== undefined) return answered
    await queue
    const text = await subagentStop($, e.agent_id, e.stop_hook_active)
    return text === null ? answered : { ...answered, block: text }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const input: PaneInput = {
      now: await $.clock.now(),
      tz: await read($, tz),
      activity: await read($, activity),
      snapshot: await read($, snapshot),
      history: await read($, history),
      git: await read($, git),
      ci: await read($, ci),
      pr: await read($, pr),
      peers: await read($, peers),
      loops: (await read($, loops)).length,
      shells: await runsOf($, await read($, shells)),
    }
    const lines = paneLines(input, e.props.bodyColumns)
    return (
      <Box flexDirection="column">
        {lines.map((line, i) => (
          <Text key={`line-${i}`} wrap="truncate-end">
            {line.length === 0 ? ' ' : line.map(seg => <Text {...THEME[seg.tone ?? "plain"]}>{seg.t}</Text>)}
          </Text>
        ))}
      </Box>
    )
  })

  // The HUD above the prompt, drawn by the engine in the person's theme. A survey takes the band;
  // switched off or hidden, the band is the engine's and the status line draws the HUD again.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    if (!(await read($, band))) {
      bandDrawn(false)
      return next(e)
    }
    const now = await $.clock.now()
    const input = {
      now,
      tz: await read($, tz),
      model: prettyModel(await $.session.model().catch(() => ''), 'Claude'),
      effort,
      startedAt: sessionStartedAt,
      snapshot: await read($, snapshot),
      shared: await sharedNow($, now),
      pr: await read($, pr),
      runs: await runsOf($, await read($, shells)),
      peers: await read($, peers),
      isWorking: e.props.isWorking,
      mates: await read($, mates),
      live,
      peerRows: settings.peerRows,
      peersOpen: await read($, peersOpen),
      canJump: rexBlock !== null,
    }
    isLiveStale = false
    const { bodyColumns, maxRows } = e.props
    const lines = bandLines(input, bodyColumns, maxRows)
    // Shells share their line with alerts and agents, so they show when the band would differ without them.
    hasBandShells = JSON.stringify(lines) !== JSON.stringify(bandLines({ ...input, runs: [] }, bodyColumns, maxRows))
    bandDrawn(lines.length > 0)
    if (lines.length === 0) return next(e)
    // Air first: an empty row above and below the band and one between its lines, given up in
    // that order (between, then around) when the rows run short, before any line is.
    const n = lines.length
    const gaps = lines.slice(1).filter(line => line.tight !== true).length
    const [pad, gap] = ([[BAND_PAD, 1], [BAND_PAD, 0], [0, 0]] as const).find(([p, g]) => n + gaps * g + 2 * p <= maxRows) ?? [0, 0]
    // The band is raised on the terminal and the desktop, the two surfaces that mount surface modules.
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const { Box, Text, Button, Link, Client } = $.ui.resolve(e)
    const Gauge = ({ part }: { part: GaugePart }) => (
      <Client key={`gauge-${part.id}`} module="../render/gauge-client.tsx" props={{ value: part.value, inner: part.inner, colour: part.colour, track: PALETTE.track }} width={gaugeCells(part.inner)} height={1} />
    )
    const Spinner = ({ part }: { part: SpinnerPart }) => <Client key={`spin-${part.id}`} module="../render/spinner-client.tsx" props={{ colour: part.colour }} width={1} height={1} />
    const onAction = (action: Action) => quietly(action === 'peers' ? togglePeers($) : (action === 'panel' ? togglePane($) : reapLoops($)).then(text => $.ui.toast(text)))
    const onJump = (block: string) => quietly(jumpTo($, block).catch(error => $.ui.toast(t('jump.failed', { why: error instanceof Error ? error.message : String(error) }))))
    const { Band } = createBandView({ Box, Text, Button, Link }, { Gauge, Spinner, onAction, onJump })
    return <Band lines={lines.slice(0, maxRows)} columns={bodyColumns} pad={pad} gap={gap} />
  })

  // While the band has a row per background shell, the engine's `N active shells` under the prompt
  // repeats it. With `hideModeHint` on, the footer also drops its permission-mode reminder and keeps
  // only what changes, such as `esc to interrupt`.
  on('ui.render', { component: 'PromptHint' }, ($, e, next) => {
    const hint = e.props.hint
      .split('·')
      .map(part => part.trim())
      .filter(part => part !== '' && !(settings.hideModeHint && /mode on|permissions on|shift\+tab|for agents/i.test(part)))
      .filter(part => !(hasBandShells && /^\d+ (?:active )?shells?$/i.test(part)))
      // The band rows every agent by name; the footer's count of them only repeats it.
      .filter(part => !(isBandDrawn && /^←\s*\d+\s+agents?$/i.test(part)))
      .join(' · ')
    return next({ ...e, props: { ...e.props, hint } })
  })

  // Bash rows and the band show each call's description to the user, whose language may not be
  // the code's: ask for it in theirs.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!settings.bashRows) return composed
    const text = `The \`description\` you give a Bash or Agent call is what the user reads to follow your work. Write it in plain ${t('prompt.languageInEnglish')} and say what the step is for, in a few words.`
    return { sections: [...composed.sections, { id: 'binnacle:tool-descriptions', scope: 'session', text }] }
  })

  // A Bash row reads by what the call is for; the engine keeps the row and its status mark, and
  // the folder and the highlighted command go under it.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (!settings.bashRows || e.surface !== 'terminal' || e.props.tool !== 'Bash') return next(e)
    const isExpanded = e.props.isExpanded === true
    const row = bashRow(e.props.input, isExpanded)
    if (row === null) return next(e)
    // Expanded, the engine draws the result inside its row, above whatever comes after the row.
    // Taking it over keeps the reading order: purpose, command, result.
    // A failure stays the engine's: it draws the error from the row whatever the output says.
    const result = isExpanded && !e.props.isErrored ? resultView(e.props.output) : null
    const engineRow = await next({
      ...e,
      props: { ...e.props, input: { ...(e.props.input as object), command: row.title }, ...(result === null ? {} : { output: undefined }) },
    })
    const { Box, Text, Code } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {engineRow}
        <Box flexDirection="column" paddingLeft={2}>
          {row.folder !== null && <Text dimColor>{row.folder}</Text>}
          <Code key="bash-command" source={row.source} language="bash" />
          {row.hidden > 0 && <Text dimColor>{`${tn('bash.moreLines', row.hidden)}${isExpanded ? '' : ` · ${t('bash.expandKey')}`}`}</Text>}
          {result !== null && (
            <Box flexDirection="row">
              <Text dimColor>{'⎿  '}</Text>
              <Box flexDirection="column" flexShrink={1}>
                {result.out !== '' && (result.language === null ? <Text>{result.out}</Text> : <Code key="bash-output" source={result.out} language={result.language} />)}
                {result.err !== '' && <Text dimColor>{result.err}</Text>}
                {result.out === '' && result.err === '' && <Text dimColor>{t('bash.noOutput')}</Text>}
              </Box>
            </Box>
          )}
        </Box>
      </Box>
    )
  })

  // The same call's result block, when the row above has already drawn it.
  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    if (!settings.bashRows || e.surface !== 'terminal' || e.props.tool !== 'Bash' || e.props.isExpanded !== true || e.props.isErrored || resultView(e.props.output) === null) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
