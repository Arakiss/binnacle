# Changelog

Every change a user of binnacle can notice. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); before 1.0.0 a minor version may
change what the band shows.

## [Unreleased]

Whose work is whose reads at a glance, and other sessions stay out of the way.

### Added

- An answer a teammate has waited on for ten minutes heads the rows on an amber line of its own:
  "advisor has waited on you for 13m: answer it or close it".
- A background shell hangs under the agent that started it, on a branch, its words in the column
  its agent's start in; a failed shell lifts its agent's family. The pointer on any line of a
  family lights all of them (a hover scope).
- `peerRows` (`here` by default): only the other sessions in this repo get a row; the rest are a
  button in the foot, `o: 3 sessions elsewhere`, with who and where under the pointer. Pressing it
  rows them all; pressing again folds them.
- Between turns the goal's line counts the agents still working.
- In a terminal that keeps program status records ([OSC 7501](https://www.superlogical.com/rex/docs/build/program-status),
  Rex today), binnacle reports what it knows beside the engine's own record: the session's goal and
  what it does now, every agent at work, waiting, stalled or done with its report's opening, and
  every background shell once it ends, failed or clean. A tab, the session picker or another device
  then says what each session and each agent is on without the band in view. `terminalStatus`
  (`auto`: only in Rex; `on`; `off`).
- In Rex a click on another session's row brings up that session's pane: focused in its window, and
  shown in each Rex app that shows this session.

### Changed

- The main loop reads `you` («tú»): its shells, the call log, and an agent waiting on it, which
  "waits for your answer" instead of "waits on team-lead".
- Between turns the heading says "your turn ended", and its second line reads "done", without the
  count of calls.
- Another session's state column says how it stands; where it works opens what it does.
- A teammate's second line drops its goal, already in Claude Code's own list of teammates.
- In Spanish a running shell reads «shell», one that ended «acabó», and commands «comandos».
- The band's panel button follows the language.

### Fixed

- The plugin tests run again on Claude Code 2.1.326, which lays the band in a column of its own
  beside its own row.

## [0.5.0] - 2026-11-10

Bash calls read by what they are for, and a message to a busy agent no longer gets lost.

### Added

- Bash rows by purpose (`bashRows`, on by default): the row reads by the call's description, the
  folder a leading `cd` moved to and the highlighted command go under it, and an expanded row
  shows its result, as JSON or a diff when it is one. The system prompt asks for those
  descriptions in the language binnacle speaks.
- A running background shell's row ends with the last line its output wrote.
- A SendMessage to an agent in the middle of a turn gets a note: the message reaches it only when
  that turn ends, so it should not be resent, nor the agent stopped before its idle notice.
- A sessions listing may mark a live session `idle: true`; such a session waits, and gets no row.

### Changed

- A TaskStop of an agent that has a message it has not received yet is refused once, with why;
  running it again goes through.
- The idle hook no longer tells an agent with a message queued that nothing will wake it.
- Sessions the listing calls idle no longer count as company in this checkout.
- The footer drops its count of agents while the band rows each of them.
- In Spanish the main loop reads «esta sesión», a running shell «segundo plano» and a failed one
  «falló (N)».

## [0.4.0] - 2026-11-09

The band now says what is being worked on, not which tool ran last.

### Added

- A heading for the session itself: its goal, what it does now (with the call that runs, or the
  model's thinking as it streams, beside it) and what it has so far; between turns, how the last
  turn ended. A pulse of the last three minutes' calls sits beside how long the turn has run.
- A small model (`haiku`) reads what each loop was asked, said and did into three short clauses.
  It is asked only when the work moved, never while the session is idle, and at most 90 times an
  hour. `/binnacle digest on|off` switches it; without it the band shows each loop's own words.
- Each agent's row says what it is on, in words, with a second line for its goal and what it has
  so far when the band has rows to spare.
- Under the pointer, an agent's row shows the task it was given, whole.
- An agent that just reported keeps a row for three minutes with how its report opens.
- Other sessions that run binnacle get a row each, with their goal and what they do now, from
  their own state files and with nothing to configure.
- A "what it is about" section at the top of the status pane.
- `tools/shot.ts` and `tools/demo.ts`, which draw the README's stills and recording from the test
  fixtures.
- CI on every push and pull request, a guide for contributors, issue forms and a security policy.

### Changed

- The model, the budgets, the repo and the branch move from the band's first two lines to one
  line at its foot.
- The main loop no longer takes a row beside the agents: the heading is its place.
- Other sessions come last, under a rule with their title.
- With the `language` option left at its default, binnacle follows Claude Code's own `language`
  setting when it has that dictionary.
- The spinner is a braille one.

## [0.3.0] - 2026-10-26

### Added

- `bun tools/quota.ts` answers how much of each rate-limit window is left, when it resets, the
  pace of the last hour and whether the window fills before it resets.
- The state file keeps each rate-limit window's last reading.

## [0.2.0] - 2026-10-26

### Added

- The full status block as a classic status line (`tools/statusline.ts`).
- The `/binnacle` command takes the chosen language's words as well as the English ones.
- Other sessions sit under their own title when they share the band, and are named by the peers
  command's `display_name`.
- With the band off, a one-line summary pinned under the prompt.

## [0.1.0] - 2026-10-26

### Added

- binnacle: a band above the Claude Code prompt with a row per agent, workflow, background shell
  and other session, context and quota gauges, liveness verdicts, alerts and a status pane.

[0.5.0]: https://github.com/Arakiss/binnacle/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Arakiss/binnacle/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Arakiss/binnacle/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Arakiss/binnacle/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Arakiss/binnacle/releases/tag/v0.1.0
