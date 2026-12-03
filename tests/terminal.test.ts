import { describe, expect, test } from 'claude-code/testing'

import { appsShowing, changes, clean, FIND_TERMINAL, placeOf, reportsOf, rexBlockOf, segment, sequenceOf, terminalOf, WRITE_TERMINAL, type Report, type ShellRecord } from '../model/terminal'
import type { Shared } from '../types'
import { IDLE, NOW, WORKING } from './fixtures'

const MIN = 60_000

/** What a sequence says, its text values decoded, so a test reads words and not base64. */
function decoded(sequence: string): Record<string, string> {
  expect(sequence.startsWith('\x1b]7501;')).toBe(true)
  expect(sequence.endsWith('\x1b\\')).toBe(true)
  const body = sequence.slice('\x1b]7501;'.length, -2)
  const pairs = body.split(':').map(pair => pair.split('=') as [string, string])
  const text = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value), c => c.charCodeAt(0)))
  return Object.fromEntries(pairs.map(([key, ...rest]) => [key, key === 'title' || key === 'msg' ? text(rest.join('=')) : rest.join('=')]))
}

const ASKED: Shared = {
  ...WORKING,
  story: { asks: ['make the band fit at 40 columns'], askedAt: NOW - 3 * MIN, said: 'Measuring the rows', brief: { goal: 'Fit the band at 40 columns', now: 'Measuring every row', done: 'Two rows fit', at: NOW - MIN } },
}

const SHELLS: ShellRecord[] = [
  { id: 'bxogwr2mq', run: { label: 'Watch the HUD tests', startedAt: NOW - 2 * MIN, state: 'running', progress: '12 pass' } },
  { id: 'b-lint', run: { label: 'Lint the plugin', startedAt: NOW - 8 * MIN, state: 'ended', code: 2, endedAt: NOW - MIN } },
  { id: 'b-gone', run: { label: 'Gone', startedAt: NOW - 8 * MIN, state: 'ended', code: null, endedAt: null } },
]

describe('the records binnacle keeps in the terminal', () => {
  test('a session nobody asked anything reports nothing', () => {
    expect(reportsOf(IDLE, [], NOW)).toEqual([])
  })

  test('the session record carries the goal as its title and what it does now, under its own id', () => {
    const [session] = reportsOf(ASKED, [], NOW)
    expect(session).toEqual({ id: 'binnacle', state: 'working', title: 'Fit the band at 40 columns', msg: 'Measuring every row' })
  })

  test('between turns it rests, and says how the last turn ended', () => {
    const rested: Shared = { ...ASKED, turn: null, story: { ...ASKED.story, outcome: 'The band fits at 40 columns.', outcomeAt: NOW - 2 * MIN } }
    expect(reportsOf(rested, [], NOW)[0]).toEqual({ id: 'binnacle', state: 'idle', title: 'Fit the band at 40 columns', msg: 'Measuring every row' })
    const unread: Shared = { ...rested, story: { ...rested.story, outcomeAt: NOW } }
    expect(reportsOf(unread, [], NOW)[0]?.msg).toBe('The band fits at 40 columns.')
  })

  test('every agent gets a record beneath the session: at work with what it is on, by its name', () => {
    const agents = reportsOf(ASKED, [], NOW).slice(1)
    expect(agents).toEqual([
      { id: 'binnacle/agent-a-width', state: 'working', title: 'width-audit', msg: 'Measure the band at 40 columns' },
      expect.objectContaining({ id: 'binnacle/agent-a-types', title: 'explore types' }),
    ])
  })

  test('an agent that just reported says done with how its report opens', () => {
    const shared: Shared = { ...ASKED, finished: [{ id: 'a-old', name: 'first-pass', endedAt: NOW - MIN, outcome: 'Found three callers' }] }
    expect(reportsOf(shared, [], NOW)).toContainEqual({ id: 'binnacle/agent-a-old', state: 'done', title: 'first-pass', msg: 'Found three callers' })
  })

  test('a stalled agent blocks: nothing will wake it but the person', () => {
    const stalled: Shared = { ...ASKED, agents: [{ id: 'a-stuck', name: 'stuck', lastAt: NOW - 30 * MIN, busy: 0, phase: 'idle', phaseAt: NOW - 30 * MIN, status: 'idle' }] }
    expect(reportsOf(stalled, [], NOW).find(r => r.id === 'binnacle/agent-a-stuck')?.state).toBe('blocked')
  })

  test('a shell is reported once it ended, the news the engine drops: a running one or one gone says nothing', () => {
    const ended: ShellRecord = { id: 'b-docs', run: { label: 'Build the docs', startedAt: NOW - 5 * MIN, state: 'ended', code: 0, endedAt: NOW - MIN } }
    const shells = reportsOf(ASKED, [...SHELLS, ended], NOW).filter(r => r.id.startsWith('binnacle/shell-'))
    expect(shells).toEqual([
      { id: 'binnacle/shell-b-lint', state: 'error', title: 'Lint the plugin', msg: 'exit 2' },
      { id: 'binnacle/shell-b-docs', state: 'done', title: 'Build the docs', msg: 'ended' },
    ])
  })
})

describe('the sequences', () => {
  test('a report becomes one OSC 7501 sequence that names binnacle and carries its words in base64', () => {
    const sequence = sequenceOf({ id: 'binnacle/agent-a', state: 'working', title: 'width-audit', msg: 'Medir la banda a 40 columnas' })
    expect(decoded(sequence)).toEqual({ state: 'working', id: 'binnacle/agent-a', app: 'binnacle', title: 'width-audit', msg: 'Medir la banda a 40 columnas' })
    expect(sequence).not.toMatch(/[\x00-\x1a\x1c-\x1f]/)
  })

  test('the words are one plain line within the caps, cut at a character, never mid UTF-8', () => {
    expect(clean('two\nlines\tand \x1b[31mred\x1b[0m', 100)).toBe('two lines and red')
    expect(clean('ññ', 3)).toBe('ñ')
    const long = decoded(sequenceOf({ id: 'binnacle', state: 'working', title: 'é'.repeat(200), msg: 'x'.repeat(5000) }))
    expect(new TextEncoder().encode(long.title).length).toBeLessThanOrEqual(192)
    expect(long.msg).toHaveLength(2048)
    expect(sequenceOf({ id: 'binnacle', state: 'working', title: 'é'.repeat(200), msg: 'x'.repeat(5000) }).length).toBeLessThan(4096)
  })

  test('an empty word is left out rather than sent empty', () => {
    expect(decoded(sequenceOf({ id: 'binnacle', state: 'idle', title: '', msg: '\n' }))).toEqual({ state: 'idle', id: 'binnacle', app: 'binnacle' })
  })

  test('an id segment keeps only the characters the protocol allows, 32 at most', () => {
    expect(segment('agent-', 'a/b:c d')).toBe('agent-abcd')
    expect(segment('shell-', 'x'.repeat(40))).toHaveLength(32)
  })
})

describe('telling the terminal only what changed', () => {
  const session: Report = { id: 'binnacle', state: 'working', title: 'Fit the band', msg: 'Measuring' }
  const agent: Report = { id: 'binnacle/agent-a', state: 'working', title: 'width-audit', msg: 'Measuring' }

  test('the first time every record is sent; the same records again send nothing', () => {
    const first = changes(new Map(), [session, agent], false)
    expect(first.sequences).toHaveLength(2)
    expect(changes(first.sent, [session, agent], false).sequences).toEqual([])
  })

  test('a record whose words changed is sent again, alone', () => {
    const { sent } = changes(new Map(), [session, agent], false)
    const next = changes(sent, [session, { ...agent, msg: 'Writing the fix' }], false)
    expect(next.sequences.map(decoded)).toEqual([expect.objectContaining({ id: 'binnacle/agent-a', msg: 'Writing the fix' })])
  })

  test('a record no longer called for is cleared; one that said done waits for the next turn', () => {
    const { sent } = changes(new Map(), [session, agent, { id: 'binnacle/agent-b', state: 'done', msg: 'Found it' }], false)
    const gone = changes(sent, [session], false)
    expect(gone.sequences.map(decoded)).toEqual([{ state: 'clear', id: 'binnacle/agent-a', app: 'binnacle' }])
    expect(gone.sent.has('binnacle/agent-b')).toBe(true)
    const back = changes(gone.sent, [session], true)
    expect(back.sequences.map(decoded)).toEqual([{ state: 'clear', id: 'binnacle/agent-b', app: 'binnacle' }])
    expect([...back.sent.keys()]).toEqual(['binnacle'])
  })
})

describe('finding the terminal', () => {
  test('in Rex binnacle reports to the device the script found; elsewhere only when asked', () => {
    expect(terminalOf('rex\n/dev/ttys004\n', 'auto')).toBe('/dev/ttys004')
    expect(terminalOf('ghostty\n/dev/ttys004\n', 'auto')).toBeNull()
    expect(terminalOf('ghostty\n/dev/ttys004\n', 'on')).toBe('/dev/ttys004')
    expect(terminalOf('rex\n/dev/ttys004\n', 'off')).toBeNull()
  })

  test('without a terminal device there is nothing to report to', () => {
    expect(terminalOf('rex\n', 'on')).toBeNull()
    expect(terminalOf('rex\n/etc/passwd\n', 'on')).toBeNull()
    expect(terminalOf('rex\n/dev/ttys004; rm -rf /\n', 'on')).toBeNull()
  })

  test('the scripts take their values as arguments, and the writer writes only to a terminal device', () => {
    expect(FIND_TERMINAL).toContain('ps -o tty=')
    expect(WRITE_TERMINAL).toContain('/dev/tty*')
    expect(WRITE_TERMINAL).toContain('"$1"')
  })
})

describe('going to another session\'s pane', () => {
  const BLOCK = 'block:01a23d5a-be1f-7d79-bc8d-8b15de43a0d1'

  test('the pane is found only in Rex, and only as a pane id', () => {
    expect(rexBlockOf(`rex\n/dev/ttys004\n${BLOCK}\n`)).toBe(BLOCK)
    expect(rexBlockOf(`rex\n\n${BLOCK}\n`)).toBe(BLOCK)
    expect(rexBlockOf(`ghostty\n/dev/ttys004\n${BLOCK}\n`)).toBeNull()
    expect(rexBlockOf('rex\n/dev/ttys004\n\n')).toBeNull()
    expect(rexBlockOf('rex\n/dev/ttys004\n--help\n')).toBeNull()
    expect(FIND_TERMINAL).toContain('${REX_BLOCK:-}')
  })

  test('where a pane sits is its session and its window, as rex block inspect prints them', () => {
    expect(placeOf(JSON.stringify({ session_id: 'session:a', block: { block_id: BLOCK, window_id: 'window:b' } }))).toEqual({ session: 'session:a', window: 'window:b' })
    expect(placeOf('{"session_id":"session:a"}')).toBeNull()
    expect(placeOf('not json')).toBeNull()
  })

  test('the pane comes up in each app that shows this session: not on a device the person is not looking at', () => {
    const clients = JSON.stringify({ clients: [
      { client_id: 'client:cli', info: { kind: 'cli' } },
      { client_id: 'client:mac', info: { kind: 'app' }, session_ids: ['session:here', 'session:there'] },
      { client_id: 'client:phone', info: { kind: 'app' }, session_ids: ['session:there'] },
    ] })
    expect(appsShowing(clients, 'session:here')).toEqual(['client:mac'])
    expect(appsShowing('{', 'session:here')).toEqual([])
  })
})
