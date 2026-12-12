/**
 * Host half of the DSH calendar bundle.
 *
 * Owns the durable calendar document (`~/.dsh/calendar/calendar.json`), the
 * model-facing `calendar_read` / `calendar_write` tools, and the same-origin
 * JSON route the Client panel calls. Both callers run through one `execute`
 * implementation, so the UI and the agent cannot drift apart.
 *
 * Rule the agent cannot break: it writes into empty slots and may replace only
 * its own planned drafts. Any block the user placed is reported as a conflict.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Loader row name. */
export const name = 'dsh-calendar'

/** The tools registry and the HTTP carrier this plugin needs to work at all. */
export const inject = ['tools', 'webServer']

const ROUTE = '/api/dsh-calendar'
const PERIODS = ['morning', 'afternoon', 'evening']
const SLOT_INDEXES = [0, 1]
const KINDS = ['deep', 'learn', 'review', 'relax', 'body', 'admin']
/**
 * Goals do not advance in "rounds" any more. Nobody knows how many rounds a
 * piece of work will take, and nobody cares which round they are in; what they
 * care about is whether the thing is still being pushed forward.
 *
 * So the one property that separates a project from a habit is TRACKING: a goal
 * that carries an expected interval between touches ("every 7 days"). A tracked
 * goal knows when it was last touched and therefore whether it is overdue; an
 * untracked goal is simply looked at on the calendar.
 *
 * `kind` survives as a derived label (`work` when tracked) so older readers and
 * older files keep working; nothing is measured by it any more.
 */
const GOAL_KINDS = ['practice', 'work']
/** How often a tracked goal expects a touch. Bounded: a year is not a cadence. */
const MAX_TRACK_DAYS = 90
const DEFAULT_TRACK_DAYS = 7
/**
 * A goal owns the only colour that matters on the page: the block it is tagged
 * to borrows it. New goals used to take the next unused entry of a fixed
 * 8-colour palette, which ran out quickly and made the ninth goal a repeat of
 * the first. They now get a generated colour instead, so nothing has to be
 * picked by hand — and the generation still keeps goals apart, because two
 * projects that share a colour are two projects you cannot tell apart.
 */
const GOAL_PALETTE = ['#4f7cff', '#12a594', '#b98cf0', '#22c55e', '#f5a524', '#ef5da8', '#e5484d', '#8b8f98']
/** Keep generated colours in a band that stays readable on a light and dark skin. */
const COLOR_SATURATION = 0.62
const COLOR_LIGHTNESS = 0.54
/** Below this hue distance (degrees) two goals read as "the same colour". */
const MIN_HUE_GAP = 26
const REVIEW_GAPS = [2, 2, 4]
/**
 * The wire contract between this Host and its Client half. They are shipped as one
 * package, but the Host is loaded once at startup while the Client bundle is
 * re-read on reload — so a panel can be NEWER than the server it talks to, and a
 * request the new panel sends may be silently ignored by the old code. Advertising
 * the version lets the panel say "restart DSH" instead of pretending it saved.
 */
const HOST_API = 2
const MAX_BODY_BYTES = 256 * 1024
/** A block's own log stays short: the latest entries, not an unbounded diary. */
const MAX_RECORDS = 50
/**
 * A goal's progress page: two overwritable snapshots (where it stands, what is
 * stuck) plus a bounded timeline of what moved since. The snapshot answers "now"
 * without reading history; the timeline answers "how did I get here" without the
 * snapshot having to grow into a diary.
 *
 * A third thing lives there too, and it is deliberately NOT either of the two:
 * ideas. An idea is not a state ("where it stands" — overwritten) and not an
 * event ("what moved" — dated, append-only); it is a claim on the future that
 * stays valid until it is used up or dropped, and a single goal routinely holds
 * a dozen. So ideas get their own shelf with their own order and their own
 * done flag, instead of being pressed into the timeline where they would blur
 * the history.
 */
const MAX_GOAL_LOG = 60
/**
 * The agent reads the tail of a goal's timeline, not its whole history: reads
 * happen on every plan, and a goal tracked for a year would otherwise crowd out
 * the day it is being planned. `progressLogTotal` reports what was elided.
 */
const READ_GOAL_LOG = 12
/** Ideas are short: the model reads all of them rather than a tail. */
const READ_GOAL_IDEAS = 40
const GOAL_ENTRY_KINDS = ['progress', 'blocker', 'note']
/** A goal's idea shelf stays bounded like everything else, but generously. */
const MAX_GOAL_IDEAS = 80
const MAX_IDEA_BYTES = 4000

/**
 * Markdown is stored as the user typed it  -  never rendered, never normalized.
 * The panel renders it on read; the Host only guards the size so one pasted
 * document cannot bloat the calendar file.
 */
function markdown(value, limit = 4000) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').slice(0, limit) : ''
}

/**
 * The daily rhythm the six slots mean in clock time.
 *
 * The windows follow what the time-management literature actually converges on:
 * ~90-minute focus blocks (one ultradian cycle) with real gaps between them and
 * hardest work first while the day's attention is cheap. The two evening blocks
 * are the exception to the "one 90-minute cycle" rule on purpose: the day has to
 * wind down, so the last block is a shorter closing block that ends at 22:00
 * rather than running into the night. Every window is a default, not a cage: a
 * block carries its own start/end.
 */
const WINDOWS = {
  'morning:0': ['09:00', '10:30'],
  'morning:1': ['10:50', '12:00'],
  'afternoon:0': ['14:00', '15:30'],
  'afternoon:1': ['15:50', '17:00'],
  'evening:0': ['19:30', '20:45'],
  'evening:1': ['21:00', '22:00'],
}

function defaultWindow(period, slot) {
  return WINDOWS[`${period}:${slot}`] ?? ['09:00', '10:00']
}

function isTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

/** A block keeps its own clock window; an explicit end must stay after the start. */
function windowOf(block) {
  const [from, to] = defaultWindow(block.period, block.slot)
  const start = isTime(block.start) ? block.start : from
  const end = isTime(block.end) && block.end > start ? block.end : to
  return end > start ? [start, end] : [start, start]
}

/** Local calendar date, `YYYY-MM-DD`. */
function dateString(date = new Date()) {
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function addDays(day, count) {
  const [year, month, date] = day.split('-').map(Number)
  return dateString(new Date(year, month - 1, date + count))
}

function isDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function isPeriod(value) {
  return PERIODS.includes(value)
}

function isSlot(value) {
  return Number.isInteger(value) && SLOT_INDEXES.includes(value)
}

function isKind(value) {
  return KINDS.includes(value)
}

function isGoalKind(value) {
  return GOAL_KINDS.includes(value)
}

/**
 * A colour is stored, not derived: the panel paints the block with exactly the
 * goal's colour, so a hand-edited file must not be able to inject a broken one.
 */
function isColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

/**
 * The colour a new goal gets.
 *
 * Two requirements pull against each other: the user should never have to pick a
 * colour, and two goals must never look alike. So this generates one rather than
 * handing out palette slots, and it searches for a hue that is as far as possible
 * from every hue already in use. The golden angle scatters candidates around the
 * wheel, which means the search rarely has to fall back to a crowded region.
 *
 * The result is stable for a given document: the same call twice with the same
 * goals picks the same colour, so a create retried after a failed save does not
 * drift.
 */
function hueOf(color) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)
  if (match === null) return null
  const [r, g, b] = [match[1], match[2], match[3]].map(part => parseInt(part, 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max === min) return null
  const delta = max - min
  let hue
  if (max === r) hue = ((g - b) / delta) % 6
  else if (max === g) hue = (b - r) / delta + 2
  else hue = (r - g) / delta + 4
  return (hue * 60 + 360) % 360
}

/** HSL (hue in degrees, s/l in 0..1) to `#rrggbb`. */
function hslToColor(hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const sector = hue / 60
  const second = chroma * (1 - Math.abs((sector % 2) - 1))
  const [r, g, b] = sector < 1 ? [chroma, second, 0]
    : sector < 2 ? [second, chroma, 0]
      : sector < 3 ? [0, chroma, second]
        : sector < 4 ? [0, second, chroma]
          : sector < 5 ? [second, 0, chroma]
            : [chroma, 0, second]
  const match = lightness - chroma / 2
  const toHex = value => Math.round((value + match) * 255).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function hueDistance(left, right) {
  const raw = Math.abs(left - right) % 360
  return raw > 180 ? 360 - raw : raw
}

/**
 * The colour for one more goal, given the colours already spoken for.
 *
 * Deterministic: the same list of taken colours always yields the same answer,
 * so a create that is retried after a failed save does not drift to a new
 * colour. The golden angle scatters the candidates around the wheel, so a page
 * of a dozen goals still ends up with a dozen distinguishable hues instead of
 * marching through a fixed palette and repeating.
 */
function pickGoalColor(takenColors, allowBrand = true) {
  const used = []
  for (const color of takenColors ?? []) {
    if (!isColor(color)) continue
    const hue = hueOf(color)
    if (hue !== null) used.push(hue)
  }
  // A brand-new page opens on the brand blue, so a first goal still looks like
  // the product. Regenerating an existing page passes `allowBrand: false`: there
  // the whole point is that nothing is stuck on a fixed palette slot.
  if (used.length === 0 && allowBrand) return GOAL_PALETTE[0]
  const offset = (used.length * 137.508) % 360
  let bestHue = offset
  let bestGap = -1
  for (let step = 0; step < 72; step += 1) {
    const hue = (offset + step * 137.508) % 360
    let gap = 360
    for (const taken of used) gap = Math.min(gap, hueDistance(hue, taken))
    if (gap > bestGap) {
      bestGap = gap
      bestHue = hue
    }
    if (bestGap >= MIN_HUE_GAP * 2) break
  }
  return hslToColor(bestHue, COLOR_SATURATION, COLOR_LIGHTNESS)
}

function nextGoalColor(document) {
  return pickGoalColor(document.goals.map(goal => goal.color))
}

/**
 * A tracking cadence in days. `null`/absent means "not tracked", which is the
 * default and a legitimate state: most goals are just looked at on the calendar.
 * The floor is 1 day (daily is meaningful), the ceiling keeps a typo from
 * silently parking a project for a year.
 */
function trackDaysOf(value) {
  const count = Number(value)
  if (!Number.isFinite(count)) return null
  const whole = Math.round(count)
  return whole >= 1 && whole <= MAX_TRACK_DAYS ? whole : null
}

/** Days between two `YYYY-MM-DD` strings, counted in the local calendar. */
function daysBetween(from, to) {
  if (!isDay(from) || !isDay(to)) return null
  const start = Date.parse(`${from}T00:00:00`)
  const end = Date.parse(`${to}T00:00:00`)
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  return Math.round((end - start) / 86400000)
}

function text(value, limit = 200) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/** Durable document path; DSH_HOME selects the host data dir, DSH_CALENDAR_FILE overrides both. */
function documentPath() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return process.env.DSH_CALENDAR_FILE ?? join(home, 'calendar', 'calendar.json')
}

function emptyDocument() {
  return {
    version: 5,
    goals: [],
    /**
     * Goal boxes: a way to file goals into named buckets on the goals tab. A
     * goal belongs to at most one box; no box means it stays loose on the page.
     * Deleting a box never deletes its goals — they fall back to loose.
     */
    goalGroups: [],
    days: {},
    pool: [],
    reviews: [],
    routines: [],
    notes: [],
    /** Free-form buckets a note can be filed into when it is not a goal. */
    collections: [],
    body: { goal: '', start: null, log: {} },
  }
}

/** Tolerate hand-edited or older files: every collection is present and typed. */
function normalize(raw) {
  const document = emptyDocument()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return document
  if (Array.isArray(raw.goals)) {
    // Hand-edited or older files may hold a goal without the progress fields, or
    // with a log that lost its shape; normalize so the panel never renders junk.
    document.goals = raw.goals
      .filter(goal => goal !== null && typeof goal === 'object')
      .map(goal => {
        goal.progress = markdown(goal.progress, MAX_IDEA_BYTES)
        goal.blockers = markdown(goal.blockers, MAX_IDEA_BYTES)
        goal.progressLog = goalLogEntries(goal.progressLog)
        goal.ideas = goalIdeas(goal.ideas)
        goal.progressUpdatedAt = isRecordTime(goal.progressUpdatedAt) ? goal.progressUpdatedAt : null
        goal.groupId = typeof goal.groupId === 'string' && goal.groupId.length > 0 ? goal.groupId : null
        goal.order = Number.isFinite(goal.order) ? goal.order : null
        // Every goal has a colour now, because its blocks are painted with it.
        // Old goals stored the same blue, so they get a distinct one here — once,
        // and only when they have not been given a colour at all.
        if (!isColor(goal.color)) goal.color = null
        goal.done = goal.done === true
        if (goal.done === true && !isDay(goal.finishedAt)) goal.finishedAt = null
        else if (!isDay(goal.finishedAt)) delete goal.finishedAt
        goal.touchAt = isDay(goal.touchAt) ? goal.touchAt : null
        /**
         * Version 4 replaced rounds with tracking. Whatever the file says, the
         * round fields are dropped: nothing measures them any more, and keeping
         * them would imply a promise the panel no longer keeps. A goal that used
         * to be "work" was the one being pushed forward over time, so it starts
         * tracked at the default cadence — with `roundStartedAt` as a decent
         * first "last touched" guess, since that is when its current stretch began.
         */
        const legacySeed = isDay(goal.roundStartedAt) ? goal.roundStartedAt : null
        const legacyWork = goal.kind === 'work' || Number.isInteger(goal.round)
        delete goal.kind
        delete goal.round
        delete goal.rounds
        delete goal.roundStartedAt
        delete goal.roundLog
        if (goal.tracking !== null && typeof goal.tracking === 'object') {
          const every = trackDaysOf(goal.tracking.every)
          if (every === null) delete goal.tracking
          else {
            goal.tracking = {
              every,
              since: isDay(goal.tracking.since) ? goal.tracking.since : null,
            }
          }
        } else if (goal.tracking === false) {
          delete goal.tracking
        } else if (legacyWork) {
          goal.tracking = { every: DEFAULT_TRACK_DAYS, since: legacySeed }
        } else {
          delete goal.tracking
        }
        return goal
      })
    // Goal identity on the calendar is colour, so a page whose goals all share
    // one blue has to be spread out. Version 3 was that migration for the fixed
    // palette; version 5 regenerates any goal still sitting on a palette entry
    // so the page reads as genuinely distinct hues, not eight recycled slots.
    const spread = !(Number(raw.version) >= 3)
    const regenerated = !(Number(raw.version) >= 5)
    const taken = []
    for (const goal of document.goals) {
      const onPalette = isColor(goal.color) && GOAL_PALETTE.includes(goal.color.toLowerCase())
      if (!isColor(goal.color) || (spread && onPalette && taken.includes(goal.color)) || (regenerated && onPalette)) {
        goal.color = pickGoalColor(taken, !regenerated)
      }
      taken.push(goal.color)
    }
  }
  if (Array.isArray(raw.goalGroups)) {
    document.goalGroups = raw.goalGroups
      .filter(group => group !== null && typeof group === 'object')
      .map(group => ({
        id: typeof group.id === 'string' ? group.id : randomUUID(),
        title: text(group.title, 60),
        icon: typeof group.icon === 'string' ? group.icon.slice(0, 8) : '',
        order: Number.isFinite(group.order) ? group.order : null,
        collapsed: typeof group.collapsed === 'boolean' ? group.collapsed : null,
        createdAt: typeof group.createdAt === 'string' ? group.createdAt : new Date().toISOString(),
      }))
      .filter(group => group.title.length > 0)
  }
  // A goal pointing at a box that no longer exists is loose, not broken.
  const groupIds = new Set(document.goalGroups.map(group => group.id))
  for (const goal of document.goals) {
    if (goal.groupId !== null && !groupIds.has(goal.groupId)) goal.groupId = null
  }
  if (Array.isArray(raw.pool)) document.pool = raw.pool.filter(item => item !== null && typeof item === 'object')
  if (Array.isArray(raw.reviews)) document.reviews = raw.reviews.filter(item => item !== null && typeof item === 'object')
  if (Array.isArray(raw.routines)) document.routines = raw.routines.filter(item => item !== null && typeof item === 'object')
  if (Array.isArray(raw.collections)) {
    document.collections = raw.collections
      .filter(item => item !== null && typeof item === 'object')
      .map(item => ({
        id: typeof item.id === 'string' ? item.id : randomUUID(),
        title: text(item.title, 80),
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      }))
      .filter(item => item.title.length > 0)
  }
  if (Array.isArray(raw.notes)) {
    document.notes = raw.notes
      .filter(note => note !== null && typeof note === 'object')
      .map(note => ({
        id: typeof note.id === 'string' ? note.id : randomUUID(),
        day: isDay(note.day) ? note.day : dateString(),
        at: typeof note.at === 'string' ? note.at : new Date().toISOString(),
        text: text(note.text, 2000),
        kind: isNoteKind(note.kind) ? note.kind : 'memo',
        topic: normalizeTopic(note.topic),
      }))
      .filter(note => note.text.length > 0)
  }
  if (raw.body !== null && typeof raw.body === 'object' && !Array.isArray(raw.body)) {
    document.body.goal = text(raw.body.goal, 160)
    document.body.start = isDay(raw.body.start) ? raw.body.start : null
    const log = raw.body.log
    if (log !== null && typeof log === 'object' && !Array.isArray(log)) {
      for (const [day, value] of Object.entries(log)) {
        if (!isDay(day) || value === null || typeof value !== 'object') continue
        const entries = Array.isArray(value.done) ? value.done : []
        document.body.log[day] = {
          done: entries
            .map(entry => (typeof entry === 'string' ? { id: entry, level: 'normal', at: null } : entry))
            .filter(entry => typeof entry?.id === 'string')
            .map(entry => ({
              id: entry.id,
              level: entry.level === 'light' ? 'light' : 'normal',
              at: typeof entry.at === 'string' ? entry.at : null,
            })),
        }
      }
    }
  }
  if (raw.days !== null && typeof raw.days === 'object' && !Array.isArray(raw.days)) {
    for (const [day, value] of Object.entries(raw.days)) {
      if (!isDay(day) || value === null || typeof value !== 'object') continue
      const blocks = Array.isArray(value.blocks) ? value.blocks : []
      const skips = Array.isArray(value.skips) ? value.skips.filter(id => typeof id === 'string') : []
      document.days[day] = {
        blocks: blocks
          .filter(block => block !== null && typeof block === 'object')
          .map(block => {
            const records = recordEntries(block.records)
            if (records.length > 0) block.records = records
            else delete block.records
            return block
          }),
        skips,
      }
    }
  }
  return document
}

/**
 * One serialized read-modify-write owner. Mutations queue behind each other so
 * the panel and a tool call in the same tick cannot lose an update.
 */
function createStore(path) {
  let queue = Promise.resolve()

  async function load() {
    let raw
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return emptyDocument()
      throw error
    }
    try {
      return normalize(JSON.parse(raw))
    } catch {
      // A corrupt file is replaced only by an explicit mutation; reads see an
      // empty calendar instead of failing the whole panel.
      return emptyDocument()
    }
  }

  async function save(document) {
    await mkdir(dirname(path), { recursive: true })
    const temporary = `${path}.${randomUUID()}.tmp`
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
  }

  return {
    read: load,
    mutate(change) {
      const run = queue.then(async () => {
        const document = await load()
        const value = change(document)
        await save(document)
        return value
      })
      queue = run.then(() => undefined, () => undefined)
      return run
    },
    /** Write only when the change reports one, so a polling read stays read-only. */
    mutateIfChanged(change) {
      const run = queue.then(async () => {
        const document = await load()
        const outcome = change(document)
        if (outcome.changed === true) await save(document)
        return outcome.value
      })
      queue = run.then(() => undefined, () => undefined)
      return run
    },
  }
}

function slotKey(period, slot) {
  return `${period}:${slot}`
}

function blocksOf(document, day) {
  return document.days[day]?.blocks ?? []
}

function findSlot(document, day, period, slot) {
  return blocksOf(document, day).find(block => block.period === period && block.slot === slot)
}

function findBlock(document, id) {
  for (const [day, value] of Object.entries(document.days)) {
    const block = value.blocks.find(candidate => candidate.id === id)
    if (block !== undefined) return { day, block, blocks: value.blocks }
  }
  return undefined
}

function firstFreeSlot(document, day) {
  for (const period of PERIODS) {
    for (const slot of SLOT_INDEXES) {
      if (findSlot(document, day, period, slot) === undefined) return { period, slot }
    }
  }
  return undefined
}

function ensureDay(document, day) {
  document.days[day] ??= { blocks: [], skips: [] }
  document.days[day].skips ??= []
  return document.days[day]
}

const NOTE_KINDS = ['tip', 'memo', 'harvest']

function isNoteKind(value) {
  return NOTE_KINDS.includes(value)
}

/**
 * A note is filed either into a goal (a 收获 about that work) or into a free
 * collection (a theme that will never become a goal, such as 人生哲理). Anything
 * else means the inbox.
 */
function normalizeTopic(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const kind = value.kind === 'goal' ? 'goal' : value.kind === 'collection' ? 'collection' : null
  if (kind === null || typeof value.id !== 'string' || value.id.length === 0) return null
  return { kind, id: value.id }
}

function topicTitles(document) {
  const titles = new Map()
  for (const goal of document.goals) titles.set(`goal:${goal.id}`, goal.title)
  for (const item of document.collections) titles.set(`collection:${item.id}`, item.title)
  return titles
}

function topicMissing(document, topic) {
  if (topic.kind === 'goal') return !document.goals.some(goal => goal.id === topic.id)
  return !document.collections.some(item => item.id === topic.id)
}

/* ------------------------------------------------------------ block records */

/**
 * A block can carry its own log: short entries written while that block is being
 * done, each stamped with the moment it was written. It answers a different
 * question from `note` (a fixed description that survives edits), from the
 * capture rail (undated thoughts), and from the review queue (the one line offered
 * when a block is completed). The log belongs to the block, so it is read and
 * written by opening that block.
 */
function isRecordTime(value) {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value))
}

function recordEntries(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(record => record !== null && typeof record === 'object')
    .map(record => ({
      id: typeof record.id === 'string' ? record.id : randomUUID(),
      at: isRecordTime(record.at) ? record.at : new Date().toISOString(),
      text: text(record.text, 2000),
      source: record.source === 'ai' ? 'ai' : 'user',
    }))
    // An empty entry is not a record; dropping it keeps the badge honest.
    .filter(record => record.text.length > 0)
    .slice(-MAX_RECORDS)
}

function publicRecord(record) {
  return { id: record.id, at: record.at, text: record.text, source: record.source ?? 'user' }
}

/* ------------------------------------------------------------ goal progress */

/**
 * A goal is not just a tag: while you work on it you know where it stands and
 * what is blocking it, and both change. Two fields hold the current truth
 * (`progress`, `blockers`) and are overwritten in place; `progressLog` holds the
 * dated entries that say how the state moved. Splitting them keeps the answer to
 * "where am I" short without losing the trail — the same reason a block keeps a
 * note plus a record log.
 */
function isGoalEntryKind(value) {
  return GOAL_ENTRY_KINDS.includes(value)
}

function goalLogEntries(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(entry => entry !== null && typeof entry === 'object')
    .map(entry => ({
      id: typeof entry.id === 'string' ? entry.id : randomUUID(),
      at: isRecordTime(entry.at) ? entry.at : new Date().toISOString(),
      kind: isGoalEntryKind(entry.kind) ? entry.kind : 'progress',
      text: text(entry.text, 2000),
      source: entry.source === 'ai' ? 'ai' : 'user',
    }))
    .filter(entry => entry.text.length > 0)
    .slice(-MAX_GOAL_LOG)
}

function publicGoalEntry(entry) {
  return { id: entry.id, at: entry.at, kind: entry.kind, text: entry.text, source: entry.source ?? 'user' }
}

/**
 * An idea keeps whatever the user typed, including markdown and line breaks.
 * Ordering is explicit (`order` grows upward), because the shelf is a scratch
 * pad the user rearranges by hand, not a feed sorted by time.
 */
function goalIdeas(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(idea => idea !== null && typeof idea === 'object')
    .map((idea, index) => ({
      id: typeof idea.id === 'string' ? idea.id : randomUUID(),
      text: markdown(idea.text, MAX_IDEA_BYTES),
      done: idea.done === true,
      order: Number.isFinite(idea.order) ? idea.order : index,
      at: isRecordTime(idea.at) ? idea.at : new Date().toISOString(),
      source: idea.source === 'ai' ? 'ai' : 'user',
    }))
    .filter(idea => idea.text.trim().length > 0)
    .slice(-MAX_GOAL_IDEAS)
}

function publicIdea(idea) {
  return { id: idea.id, text: idea.text, done: idea.done === true, order: idea.order, at: idea.at, source: idea.source ?? 'user' }
}

/** Both snapshots and the timeline move to whichever goal is asked for. */
function resetGoalProgress(goal) {
  goal.progress = ''
  goal.blockers = ''
  goal.progressLog = []
  goal.ideas = []
  goal.progressUpdatedAt = null
}

/* ----------------------------------------------------------------- movement */

/**
 * The movement week, built from the WHO 2020 physical-activity guidelines:
 * 150-300 minutes of moderate aerobic activity (or 75-150 vigorous) a week,
 * muscle-strengthening on two or more days, and less uninterrupted sitting.
 * 150 moderate minutes is also the ACSM maintenance dose, so the weekly target
 * is not a guess.
 *
 * The default is indoor and equipment-light, because that is the constraint that
 * actually decides whether a session happens: resistance work and short HIIT need
 * no run and no gym. Vigorous minutes count double toward the weekly dose (WHO),
 * so a 12-minute HIIT day is a real aerobic contribution rather than a garnish.
 * Each day keeps one outdoor variant for days when going out is possible, and one
 * lighter variant for days when it is not.
 *
 * Every day is a list of concrete movements with sets, reps, or seconds and one
 * form cue each, because "do resistance training" is not an instruction anyone can
 * follow at home. The resistance sessions follow the ACSM prescription (2-3 sets
 * of 8-12 reps, major muscle groups, 60 s rest, 2+ days a week); the HIIT days
 * follow the bodyweight high-intensity circuit format published in ACSM's Health &
 * Fitness Journal (30 s work / 30 s rest, 2 rounds) with warm-up and cool-down.
 *
 * The seven days are a template, not a scoreboard. The prescription depends on
 * the week's accumulated dose and the previous day, never on whether the user
 * was at a desk: a missed day creates no debt, and a rest day is a prescription.
 */
const BODY_WEEK = [
  {
    id: 'strength-a',
    weekday: 1,
    title: '力量 · 上肢与核心',
    minutes: 20,
    intensity: '中',
    place: '室内',
    equipment: '弹力带或水瓶可选',
    aerobic: 10,
    vigorous: 0,
    strength: 1,
    mobility: 0,
    detail: '推、拉、核心各一个动作，每个 2-3 组；组间休息 60 秒。',
    warmup: '原地踏步 1 分钟；绕肩 15 次 ×2；肩胛后缩 10 次',
    steps: [
      { name: '俯卧撑（撑桌或跪姿）', dose: '8-12 次 ×3 组，组间 60 秒', cue: '手在肩正下方，身体一条线；胸口接近桌面再推起，别塌腰' },
      { name: '弹力带或水瓶划船', dose: '12 次 ×3 组，组间 60 秒', cue: '先收肩胛再拉肘，肘过腰侧；全程不耸肩' },
      { name: '平板支撑', dose: '20-40 秒 ×3 组，组间 45 秒', cue: '前臂在肩下，夹臀收腹；腰不许塌，塌了就停' },
      { name: '死虫', dose: '8 次/侧 ×2 组', cue: '腰贴地，对侧手脚慢慢伸远，别甩' },
    ],
    cooldown: '站姿扩胸 + 三头肌拉伸，各 30 秒',
    lighter: { title: '轻力量 · 上肢', minutes: 10, detail: '椅子俯卧撑 6-8 次 ×2；坐姿划船 10 次 ×2；站姿拉伸 2 分钟。' },
    outdoor: null,
    circuit: null,
  },
  {
    id: 'hiit',
    weekday: 2,
    title: 'HIIT · 短间歇',
    minutes: 12,
    intensity: '高',
    place: '室内',
    equipment: '无器械',
    aerobic: 24,
    vigorous: 12,
    strength: 0,
    mobility: 0,
    detail: '四个动作，30 秒做 / 30 秒歇，跑 2 轮；喘到说不了整句就对了。',
    warmup: '原地踏步 2 分钟；开合跳 20 秒 ×2；髋绕环 10 次/侧',
    steps: [
      { name: '开合跳', dose: '30 秒', cue: '前脚掌落地，膝盖微屈缓冲，手臂到头顶' },
      { name: '深蹲', dose: '30 秒', cue: '臀往后坐，膝对脚尖；站起时呼气，别憋气' },
      { name: '登山跑', dose: '30 秒', cue: '平板位，膝盖交替找胸口；臀别抬起来' },
      { name: '原地高抬腿', dose: '30 秒', cue: '膝抬到髋高，手臂摆动，落地轻' },
    ],
    cooldown: '慢走 2 分钟；小腿靠墙拉伸 30 秒/侧',
    circuit: { rounds: 2, work: '30 秒', rest: '30 秒' },
    lighter: { title: '低强度间歇', minutes: 10, detail: '同样四个动作，20 秒动 / 40 秒歇 ×6；动作放慢一半。' },
    outdoor: { title: '户外冲刺走', detail: '热身 3 分钟；快走/慢跑 1 分钟 + 慢走 1 分钟 ×6；放松 3 分钟。' },
  },
  {
    id: 'mobility-walk',
    weekday: 3,
    title: '灵活性 + 低强度有氧',
    minutes: 25,
    intensity: '低',
    place: '都可以',
    equipment: '无器械',
    aerobic: 25,
    vigorous: 0,
    strength: 0,
    mobility: 1,
    detail: '三个拉伸各两遍，再走 25 分钟；强度到"能说话、不能唱歌"。',
    warmup: '走动 2 分钟',
    steps: [
      { name: '髋屈肌拉伸', dose: '45 秒/侧 ×2', cue: '骨盆后倾，别塌腰往前顶；后面那条腿夹臀' },
      { name: '胸椎旋转', dose: '8 次/侧 ×2', cue: '手扶头，转的是上背不是腰；慢慢转' },
      { name: '肩绕环', dose: '10 次/方向 ×2', cue: '幅度大、速度慢，别耸肩' },
      { name: '原地踏步或快走', dose: '25 分钟', cue: '能说话、不能唱歌；手臂自然摆' },
    ],
    cooldown: '小腿靠墙拉伸 30 秒/侧',
    lighter: { title: '只活动关节', minutes: 10, detail: '三个拉伸各 1 分钟，再走动 5 分钟。' },
    outdoor: { title: '户外快走', detail: '髋/肩拉伸 5 分钟 + 快走 25 分钟。' },
    circuit: null,
  },
  {
    id: 'strength-b',
    weekday: 4,
    title: '力量 · 下肢与臀',
    minutes: 20,
    intensity: '中',
    place: '室内',
    equipment: '无器械（可负重）',
    aerobic: 10,
    vigorous: 0,
    strength: 1,
    mobility: 0,
    detail: '蹲、弓步、臀桥、提踵；手里拿书或水桶就变成负重。',
    warmup: '原地踏步 2 分钟；髋绕环 10 次/侧；徒手深蹲 10 次',
    steps: [
      { name: '深蹲或坐站', dose: '12-15 次 ×3 组，组间 60 秒', cue: '膝对脚尖，胸口抬着；坐到大腿接近平行再起' },
      { name: '箭步蹲（可扶墙）', dose: '8 次/侧 ×2 组', cue: '后膝垂直往下，前膝不超过脚尖，躯干直立' },
      { name: '臀桥', dose: '12-15 次 ×3 组，组间 45 秒', cue: '脚跟离臀近；顶点夹臀停 1 秒再落' },
      { name: '提踵', dose: '15-20 次 ×2 组', cue: '慢起慢落，顶点停一下，别弹' },
    ],
    cooldown: '股四头肌 + 臀肌拉伸，各 30 秒/侧',
    lighter: { title: '轻力量 · 下肢', minutes: 10, detail: '坐站 8 次 ×2；臀桥 10 次 ×2。' },
    outdoor: null,
    circuit: null,
  },
  {
    id: 'interval',
    weekday: 5,
    title: '间歇 · 快慢交替',
    minutes: 15,
    intensity: '中高',
    place: '室内',
    equipment: '无器械',
    aerobic: 30,
    vigorous: 10,
    strength: 0,
    mobility: 0,
    detail: '快 1 分钟 / 慢 1 分钟 ×6；快的部分到"说短句费劲"。',
    warmup: '原地踏步 3 分钟；踝/腕绕环各 10 次',
    steps: [
      { name: '快（快走 / 开合跳 / 高抬腿，任选）', dose: '1 分钟', cue: '强度到说短句费劲；动作不变形，跳不动就换成原地快走' },
      { name: '慢（慢走 / 原地踏步）', dose: '1 分钟', cue: '呼吸降下来再进下一轮，别站着不动' },
      { name: '快慢交替', dose: '共 6 轮，合计 12 分钟', cue: '第一轮别冲到极限，留两轮余量' },
    ],
    cooldown: '慢走 2 分钟；小腿拉伸 30 秒/侧',
    circuit: { rounds: 6, work: '1 分钟', rest: '1 分钟' },
    lighter: { title: '匀速快走', minutes: 15, detail: '15 分钟匀速快走或原地踏步，不做交替。' },
    outdoor: { title: '户外快走间歇', detail: '快走 3 分钟 / 常速 1 分钟 ×5。' },
  },
  {
    id: 'long',
    weekday: 6,
    title: '长时间低强度',
    minutes: 45,
    intensity: '低',
    place: '户外或居家',
    equipment: '无器械',
    aerobic: 45,
    vigorous: 0,
    strength: 0,
    mobility: 0,
    detail: '三选一：走路/骑车 45 分钟；居家原地踏步 30 分钟；或上下楼梯 8 趟。',
    warmup: '慢走 3 分钟',
    steps: [
      { name: '走路 / 骑车 / 游泳', dose: '45 分钟', cue: '全程能对话，不看配速；这是本周最长的一段' },
      { name: '居家替代：原地踏步', dose: '30 分钟', cue: '摆臂、抬腿到膝盖高度；可以边看东西边走' },
      { name: '居家替代：上下楼梯', dose: '8 趟（上下各一次算一趟）', cue: '扶栏杆，下去慢、上来稳；膝盖疼就换踏步' },
    ],
    cooldown: '小腿 + 髋拉伸 3 分钟',
    lighter: { title: '短走', minutes: 20, detail: '20 分钟散步或原地踏步，不必凑时长。' },
    outdoor: { title: '户外长时间走', detail: '45 分钟走路或骑车，能对话的速度。' },
    circuit: null,
  },
  {
    id: 'recovery',
    weekday: 0,
    title: '主动恢复',
    minutes: 20,
    intensity: '低',
    place: '都可以',
    equipment: '无器械',
    aerobic: 15,
    vigorous: 0,
    strength: 0,
    mobility: 1,
    detail: '散步 15 分钟，再拉伸三个部位；不算训练，算给下周留余地。',
    warmup: '慢走 5 分钟',
    steps: [
      { name: '散步', dose: '15 分钟', cue: '轻松走，不追速度；可以顺路晒太阳' },
      { name: '小腿拉伸', dose: '30 秒/侧 ×2', cue: '脚跟压地，膝盖伸直，身体前倾' },
      { name: '髋屈肌拉伸', dose: '45 秒/侧', cue: '骨盆后倾，别塌腰' },
      { name: '胸 / 肩拉伸', dose: '30 秒/侧', cue: '手扶门框，身体慢慢前移' },
    ],
    cooldown: '',
    lighter: { title: '只拉伸', minutes: 8, detail: '8 分钟静态拉伸，重点小腿和髋。' },
    outdoor: { title: '户外散步', detail: '15 分钟散步 + 5 分钟拉伸。' },
    circuit: null,
  },
]

/** Weekly targets straight from the guideline above. */
const BODY_TARGETS = { aerobic: 150, strength: 2, mobility: 2, vigorous: 2 }

const BODY_RATIONALE = '依据 WHO 2020 身体活动指南：每周 150-300 分钟中等强度有氧（或 75-150 分钟高强度，'
  + '高强度 1 分钟算 2 分钟）、至少 2 天力量训练、减少连续久坐。力量动作按 ACSM 建议（2-3 组 ×8-12 次、'
  + '覆盖大肌群、组间 60 秒、每周至少 2 天）；HIIT 用 ACSM Health & Fitness Journal 的体重高强度循环格式'
  + '（30 秒做 / 30 秒歇 ×2 轮）。都排在室内也能做的动作上，出得去那天换成户外版。'

function dayNumber(day) {
  const [year, month, date] = day.split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, date) / 86400000)
}

/** `0` is Sunday, matching `Date#getDay` and the template rows. */
function weekdayOf(day) {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date).getDay()
}

function mondayOf(day) {
  const weekday = weekdayOf(day)
  return addDays(day, -(weekday === 0 ? 6 : weekday - 1))
}

function bodyTemplate(day) {
  return BODY_WEEK.find(item => item.weekday === weekdayOf(day))
}

function bodyWeekOf(document, day, today) {
  const start = isDay(document.body.start) ? document.body.start : today
  const week = Math.floor((dayNumber(day) - dayNumber(start)) / 7) + 1
  return { week: Math.max(1, week), deload: week >= 4 && week % 4 === 0 }
}

/** Program length, rounded to five minutes only when a deload scales it. */
function bodyMinutes(template, deload) {
  if (!deload) return template.minutes
  return Math.max(5, Math.round((template.minutes * 0.75) / 5) * 5)
}

/** What the day's dose counts as, for the weekly totals. */
function bodyLogEntries(document, day) {
  const template = bodyTemplate(day)
  const entries = document.body.log[day]?.done ?? []
  return entries.filter(entry => entry.id === template.id)
}

function bodyDone(document, day) {
  return bodyLogEntries(document, day).length > 0
}

/**
 * Today's prescription: one movement task with a reason, plus the week it belongs
 * to. Derived only from the date, the program week, and what the user marked done.
 */
function bodyPlan(document, day) {
  const today = dateString()
  const template = bodyTemplate(day)
  const { week, deload } = bodyWeekOf(document, day, today)
  const minutes = bodyMinutes(template, deload)
  const lighterMinutes = bodyMinutes(template.lighter, deload)
  const entries = bodyLogEntries(document, day)
  const logged = entries[0] ?? null
  const stats = { aerobic: 0, strength: 0, mobility: 0, vigorous: 0 }
  const weekStart = mondayOf(day)
  const weekDays = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index))
  for (const other of weekDays) {
    const item = bodyTemplate(other)
    for (const entry of bodyLogEntries(document, other)) {
      const light = entry.level === 'light'
      // The light variant is the same habit, not the same dose: it keeps the
      // session count (it happened) but only 60% of the aerobic minutes, and it
      // does not count as a vigorous session.
      const factor = light ? 0.6 : 1
      stats.aerobic += Math.round(item.aerobic * factor)
      stats.strength += item.strength
      stats.mobility += item.mobility
      if (item.vigorous > 0 && !light) stats.vigorous += 1
    }
  }
  const previous = addDays(day, -1)
  const previousTemplate = bodyTemplate(previous)
  const previousDone = bodyDone(document, previous)

  let why
  if (deload) {
    why = `第 ${week} 周是减量周：容量降到 75%，恢复本身就是这周的训练。`
  } else if (template.strength > 0) {
    const missing = Math.max(0, BODY_TARGETS.strength - stats.strength)
    why = missing > 0
      ? `本周力量还差 ${missing} 次；两次力量之间隔 48 小时以上，所以安排在周一和周四。全在室内，不需要器械。`
      : '本周力量已经够了，今天这一练是额外的一次，做不动就跳过。'
  } else if (template.vigorous > 0) {
    const missing = Math.max(0, BODY_TARGETS.vigorous - stats.vigorous)
    why = missing > 0
      ? `本周高强度还差 ${missing} 次。${minutes} 分钟 HIIT 就计入，室内原地就能做，不用出门。`
      : '本周高强度已经够了，今天这一次是额外的；喘不上气就停，别硬撑。'
  } else if (template.aerobic > 0) {
    why = `本周有氧累计 ${stats.aerobic} / ${BODY_TARGETS.aerobic} 分钟，今天补 ${minutes} 分钟。`
  } else {
    why = '今天不训练，只活动关节。它和你今天排没排工作无关——剂量是按周算的。'
  }

  const recent = [1, 2, 3].map(offset => {
    const other = addDays(day, -offset)
    const item = bodyTemplate(other)
    return {
      day: other,
      id: item.id,
      title: item.title,
      done: bodyDone(document, other),
      level: bodyLogEntries(document, other)[0]?.level ?? null,
    }
  })

  const next = [1, 2, 3].map(offset => {
    const other = addDays(day, offset)
    const item = bodyTemplate(other)
    const info = bodyWeekOf(document, other, today)
    return {
      day: other,
      title: item.title,
      minutes: bodyMinutes(item, info.deload),
      place: item.place,
      deload: info.deload,
    }
  })

  const weekPlan = weekDays.map(other => {
    const item = bodyTemplate(other)
    const info = bodyWeekOf(document, other, today)
    return {
      day: other,
      title: item.title,
      minutes: bodyMinutes(item, info.deload),
      place: item.place,
      kind: item.strength > 0 ? 'strength' : item.vigorous > 0 ? 'vigorous' : item.mobility > 0 ? 'mobility' : 'aerobic',
      warmup: item.warmup,
      steps: item.steps.map(step => ({ name: step.name, dose: step.dose, cue: step.cue })),
      circuit: item.circuit ?? null,
      done: bodyDone(document, other),
      today: other === day,
    }
  })

  return {
    day,
    week,
    deload,
    goal: document.body.goal,
    item: {
      id: template.id,
      title: template.title,
      minutes,
      intensity: template.intensity,
      place: template.place,
      equipment: template.equipment,
      detail: template.detail,
      warmup: template.warmup,
      steps: template.steps.map(step => ({ name: step.name, dose: step.dose, cue: step.cue })),
      cooldown: template.cooldown,
      circuit: template.circuit ?? null,
      aerobic: template.aerobic,
      vigorous: template.vigorous,
      strength: template.strength,
      mobility: template.mobility,
      lighter: { ...template.lighter, minutes: lighterMinutes },
      outdoor: template.outdoor ?? null,
    },
    done: logged !== null,
    level: logged?.level ?? null,
    why,
    stats: {
      aerobic: { done: stats.aerobic, target: BODY_TARGETS.aerobic },
      strength: { done: stats.strength, target: BODY_TARGETS.strength },
      mobility: { done: stats.mobility, target: BODY_TARGETS.mobility },
      vigorous: { done: stats.vigorous, target: BODY_TARGETS.vigorous },
    },
    yesterday: { day: previous, title: previousTemplate.title, done: previousDone },
    recent,
    next,
    weekPlan,
    rationale: BODY_RATIONALE,
  }
}


function publicBlock(block) {
  const [start, end] = windowOf(block)
  return {
    id: block.id,
    period: block.period,
    slot: block.slot,
    start,
    end,
    title: block.title,
    kind: block.kind,
    goalId: block.goalId ?? null,
    status: block.status ?? 'planned',
    source: block.source ?? 'user',
    ...(block.note ? { note: block.note } : {}),
    ...(Array.isArray(block.records) && block.records.length > 0
      ? { records: block.records.map(publicRecord) }
      : {}),
  }
}

/**
 * When was this goal last pushed forward?
 *
 * Three things count as a touch, and the answer is the latest of them:
 *  - an explicit "记一次推进" (stamped on the goal),
 *  - a dated entry on its timeline (writing down what moved IS moving),
 *  - a tagged block the user ticked done.
 *
 * Nothing else does. Creating the goal is not a touch (otherwise every new goal
 * would look freshly tracked), and a scheduled-but-unfinished block is not one
 * either — that is the plan working, not the project moving.
 */
function lastTouchOf(goal, blocksByGoal) {
  const stamps = []
  if (isDay(goal.touchAt)) stamps.push(goal.touchAt)
  // The cadence's own start is a fallback, not evidence: it exists so a goal
  // migrated from the old round model (or just switched on) has a starting
  // point to count from instead of reading as "never touched since forever".
  if (isDay(goal.tracking?.since)) stamps.push(goal.tracking.since)
  const log = Array.isArray(goal.progressLog) ? goal.progressLog : []
  for (const entry of log) {
    if (typeof entry?.at !== 'string') continue
    const day = entry.at.slice(0, 10)
    if (isDay(day)) stamps.push(day)
  }
  for (const day of blocksByGoal?.get(goal.id) ?? []) stamps.push(day)
  if (stamps.length === 0) return null
  return stamps.reduce((latest, day) => (day > latest ? day : latest))
}

/** goalId -> the days on which a tagged block was completed. */
function doneBlockDays(document) {
  const map = new Map()
  for (const [day, value] of Object.entries(document.days ?? {})) {
    for (const block of value?.blocks ?? []) {
      if (block?.status !== 'done' || typeof block.goalId !== 'string') continue
      const held = map.get(block.goalId)
      if (held === undefined) map.set(block.goalId, [day])
      else held.push(day)
    }
  }
  return map
}

/**
 * The tracking picture for one goal, or `null` when it is not tracked.
 *
 * `due` is the day it expects a touch; `overdue` is the only state the panel
 * treats as an alarm, and it starts the day AFTER `due`, so "due today" reads as
 * "today is the day" rather than as a debt at 00:01.
 */
function trackingOf(goal, lastTouch, today) {
  const every = trackDaysOf(goal.tracking?.every)
  if (every === null) return null
  const since = lastTouch === null ? null : daysBetween(lastTouch, today)
  const due = lastTouch === null ? null : addDays(lastTouch, every)
  return {
    every,
    lastTouch,
    daysSince: since,
    due,
    overdue: due !== null && today > due,
    dueToday: due !== null && today === due,
  }
}

/**
 * A goal is a tag on blocks, plus the one property that separates a project
 * from a habit: whether it is tracked, and how often it expects a touch.
 */
function publicGoal(goal, lastTouch = null, today = dateString()) {
  const tracking = trackingOf(goal, lastTouch, today)
  // `kind` is derived now, never stored as a choice: a tracked goal is the thing
  // people used to call "work". Older readers keep working, and the panel stops
  // asking a question whose answer is just "am I tracking this".
  const kind = tracking === null ? 'practice' : 'work'
  const log = Array.isArray(goal.progressLog) ? goal.progressLog : []
  const ideas = Array.isArray(goal.ideas) ? goal.ideas : []
  return {
    id: goal.id,
    title: goal.title,
    kind,
    ...(goal.note ? { note: goal.note } : {}),
    // The colour is always present, so a block tagged with this goal always has
    // something to paint itself with. `null` never leaks into the panel.
    color: isColor(goal.color) ? goal.color : GOAL_PALETTE[0],
    // Closing a goal is available to every kind, not only to a deliverable:
    // "I stopped practising this" is a real end state, and archive (which leaves
    // the page entirely) was the only way to say it.
    done: goal.done === true,
    ...(isDay(goal.finishedAt) ? { finishedAt: goal.finishedAt } : {}),
    // Tracking travels as one object or not at all; `null` is "not tracked",
    // which is the default and not a missing value.
    tracking,
    // Both snapshots travel with every goal, empty or not: the panel shows the
    // same fields for both kinds, and an empty string is the honest "not written".
    progress: goal.progress ?? '',
    blockers: goal.blockers ?? '',
    progressUpdatedAt: isRecordTime(goal.progressUpdatedAt) ? goal.progressUpdatedAt : null,
    progressLog: log.slice(-MAX_GOAL_LOG).map(publicGoalEntry),
    // Ideas are shelved separately from the timeline: a goal keeps many of them,
    // and each one has its own order and its own "used up" flag. They travel in
    // shelf order (lowest `order` on top), never in insertion order, so the panel
    // and the model read the same arrangement the user dragged into place.
    ideas: ideas.slice(-MAX_GOAL_IDEAS).map(publicIdea)
      .sort((left, right) => left.order - right.order),
    ideaOpen: ideas.filter(idea => idea.done !== true).length,
    // The card shows one line at rest, so the newest dated entry rides along.
    ...(log.length > 0 ? { lastProgress: publicGoalEntry(log[log.length - 1]) } : {}),
    // Filing: a goal sits in at most one box, and a loose goal stays on the page.
    groupId: goal.groupId ?? null,
    order: Number.isFinite(goal.order) ? goal.order : null,
  }
}

/**
 * One goal as the panel and the model read it. The tracking state depends on
 * the document (completed blocks count as touches), so this is the single place
 * that stitches the two together — every write returns through it.
 */
function presentGoal(document, goal, today = dateString()) {
  return publicGoal(goal, lastTouchOf(goal, doneBlockDays(document)), today)
}

function publicRoutine(routine) {
  return {
    id: routine.id,
    title: routine.title,
    period: routine.period,
    slot: routine.slot,
    kind: routine.kind ?? 'learn',
    goalId: routine.goalId ?? null,
  }
}

/** A goal box, with how many goals it currently holds. */
function publicGoalGroup(document, group) {
  const held = document.goals.filter(goal => goal.archived !== true && goal.groupId === group.id)
  return {
    id: group.id,
    title: group.title,
    ...(group.icon ? { icon: group.icon } : {}),
    order: Number.isFinite(group.order) ? group.order : null,
    // `null` means "the user has not chosen yet": the panel then decides from
    // activity. A boolean is an explicit choice and always wins.
    collapsed: typeof group.collapsed === 'boolean' ? group.collapsed : null,
    count: held.length,
  }
}

/**
 * Fixed anchors the user repeats every day. They materialize as real blocks from
 * today forward, once per day, and only into an empty slot. Deleting one for a
 * day records a skip, so the next read does not bring it back.
 * @returns whether anything was added.
 */
function materializeRoutines(document, from, to) {
  const today = dateString()
  const start = from < today ? today : from
  let changed = false
  for (let day = start; day <= to; day = addDays(day, 1)) {
    for (const routine of document.routines) {
      if (routine.enabled === false) continue
      if (!isPeriod(routine.period) || !isSlot(routine.slot)) continue
      if ((document.days[day]?.skips ?? []).includes(routine.id)) continue
      if (findSlot(document, day, routine.period, routine.slot) !== undefined) continue
      const [start, end] = defaultWindow(routine.period, routine.slot)
      ensureDay(document, day).blocks.push({
        id: randomUUID(),
        routineId: routine.id,
        period: routine.period,
        slot: routine.slot,
        start,
        end,
        title: routine.title,
        kind: isKind(routine.kind) ? routine.kind : 'learn',
        goalId: routine.goalId ?? null,
        status: 'planned',
        source: 'routine',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      changed = true
    }
  }
  return changed
}

function dueReviews(document, through) {
  return document.reviews
    .filter(item => item.done !== true && typeof item.due === 'string' && item.due <= through)
    .sort((left, right) => left.due.localeCompare(right.due))
    .map(item => ({ id: item.id, title: item.title, learned: item.learned ?? '', due: item.due, stage: item.stage ?? 0 }))
}

/** The compact view the panel and the model both read. */
function buildState(document, from, to) {
  const today = dateString()
  const days = {}
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const blocks = blocksOf(document, day).map(publicBlock)
    const taken = new Set(blocks.map(block => slotKey(block.period, block.slot)))
    const free = []
    for (const period of PERIODS) {
      for (const slot of SLOT_INDEXES) {
        if (!taken.has(slotKey(period, slot))) free.push(slotKey(period, slot))
      }
    }
    const done = blocks.filter(block => block.status === 'done').length
    days[day] = {
      blocks,
      free,
      done,
      total: blocks.length,
    }
  }
  // A goal's "last touched" comes from its own stamps plus the days its tagged
  // blocks were completed. Built once per read so N goals do not re-scan every
  // block N times.
  const touches = doneBlockDays(document)
  return {
    // Lets the panel detect that the Host it is talking to is older than itself.
    hostApi: HOST_API,
    today,
    from,
    to,
    days,
    goals: document.goals
      .filter(goal => goal.archived !== true)
      .map(goal => publicGoal(goal, lastTouchOf(goal, touches), today)),
    goalGroups: document.goalGroups
      .slice()
      // The shelf order is `order`; a box without one keeps its creation order
      // after the numbered ones, so a hand-added box never jumps to the top.
      .sort((left, right) => (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER))
      .map(group => publicGoalGroup(document, group)),
    routines: document.routines.filter(routine => routine.enabled !== false).map(publicRoutine),
    windows: WINDOWS,
    pool: document.pool.map(item => ({
      id: item.id,
      title: item.title,
      kind: item.kind ?? 'learn',
      goalId: item.goalId ?? null,
      addedAt: item.addedAt ?? null,
    })),
    reviewsDue: dueReviews(document, today),
    body: bodyPlan(document, today),
    collections: document.collections.map(item => ({ id: item.id, title: item.title })),
    notes: (() => {
      const titles = topicTitles(document)
      return [...document.notes]
        .sort((left, right) => String(right.at).localeCompare(String(left.at)))
        .slice(0, 200)
        .map(note => ({
          id: note.id,
          day: note.day,
          at: note.at,
          text: note.text,
          kind: note.kind,
          topic: note.topic ?? null,
          topicTitle: note.topic ? titles.get(`${note.topic.kind}:${note.topic.id}`) ?? null : null,
        }))
    })(),
    notesTotal: document.notes.length,
  }
}

/** The agent-facing rules, restated in every read so a fresh session cannot guess. */
const RULES = {
  periods: PERIODS,
  slotsPerPeriod: SLOT_INDEXES.length,
  slotKeys: PERIODS.flatMap(period => SLOT_INDEXES.map(slot => slotKey(period, slot))),
  agentWrite: 'Fill empty slots only. An existing block the user placed is never overwritten: it comes back in conflicts. '
    + 'A block whose source is "ai" and status is "planned" is your own draft and may be replaced or moved.',
  routineBlocks: 'Blocks with source "routine" are the user\'s fixed daily anchors; they occupy a slot like a user block.',
  movement: 'Movement is prescribed daily from the WHO 2020 guidelines and does not depend on the day\'s blocks: '
    + 'state.body carries today\'s task (item), the week (week, deload), the weekly totals (stats), what happened '
    + '(recent, yesterday), what is next (next), and the user\'s long-term aim (goal). Record a finished session only '
    + 'when the user says so (body_done). Never infer it from the calendar.',
  notes: 'notes are the user\'s quick captures, newest first. A note may be filed to a goal (topic.kind "goal") or to a '
    + 'free collection (topic.kind "collection", e.g. 人生哲理 — a theme that never becomes a goal); no topic means the '
    + 'inbox. Read them for context; add, file, or delete one only when the user says so (note_add, note_topic, '
    + 'collection_add, note_delete).',
  blockRecords: 'A block may carry records: timestamped entries the user writes inside that block while doing it '
    + '(each block shows 记录 N). They are separate from the block note, from the capture rail, and from the review '
    + 'queue. Read them for context; add one only when the user asks (record_add), and edit/delete only a record your '
    + 'own writes created (record_edit / record_delete) — the user\'s records are theirs.',
  goalTracking: 'A goal may be TRACKED. tracking is either null (not tracked — the default: the goal is simply looked at on '
    + 'the calendar) or { every, lastTouch, daysSince, due, overdue, dueToday }: an expected interval in days between '
    + 'touches, when it was last touched, and whether it is late. lastTouch is the latest of the goal\'s own touchAt stamp, '
    + 'its newest timeline entry, and a tagged block the user completed. "记一次推进" is goal_update touch: true. Start or '
    + 'retune tracking with track_days (or tracking.every); tracking: false stops it. Overdue is the only state that should '
    + 'ever be reported as a problem, and it starts the day after due. Do not invent a touch — never set one because a '
    + 'block was merely scheduled.',
  goalKinds: 'kind is DERIVED, not chosen: "work" when the goal is tracked, "practice" when it is not. Older files and '
    + 'callers may still send goal_kind, which now means "start/stop tracking". There are no rounds any more: a goal does '
    + 'not advance through numbered rounds, so never count or report one. A goal is a tag on blocks, not a task tree — do '
    + 'not create sub-goals.',
  goalColors: 'A goal carries a color (hex). That colour is the goal\'s own on the goals page and also the colour of every '
    + 'block tagged with it, so on the calendar a colour means "this block belongs to that goal". An untagged block is '
    + 'neutral. A new goal is given the least-used palette colour automatically; change it with goal_update color only '
    + 'when the user asks.',
  blockKind: 'A block still carries a legacy "kind" (deep/learn/review/relax/body/admin) for compatibility, but the panel no '
    + 'longer offers or displays it: blocks are coloured by their goal, not by a category. Never ask the user to classify a '
    + 'block, and do not set kind on a new block unless they ask for a specific one.',
  goalProgress: 'A goal also has a progress page. progress and blockers are two overwritable snapshots (where it stands now, '
    + 'what is stuck now) and accept markdown. progressLog is a dated timeline of entries (kind "progress", "blocker", or "note"), '
    + 'read as its most recent entries with progressLogTotal reporting the full count. Read both '
    + 'before advising on a goal. Update a snapshot with goal_update (progress / blockers); append to the timeline with '
    + 'goal_progress; rewrite or remove an entry with goal_progress_edit / goal_progress_delete. The user has granted full '
    + 'access, so entries written by the user may be edited or deleted — still, do it only when the user asks, and prefer '
    + 'appending a new entry over rewriting history.',
  goalIdeas: 'A goal also has an idea shelf: goal.ideas holds ideas for that goal (each with text as markdown, done, order, '
    + 'and ideaOpen counting the ones not yet used up). An idea is NOT a progress entry and NOT a blocker: it is a claim on '
    + 'the future, many can pile up, and one turning out useful does not close the others. Add one with goal_idea, mark it '
    + 'used up / revive it / reorder it with goal_idea_edit (done, order), remove it with goal_idea_delete. Add an idea only '
    + 'when the user asks, or file a thought they dictated; never move existing ideas into progressLog.',
  goalGroups: 'Goals can be filed into boxes (goalGroups). A goal has groupId: a box id, or null when it is loose on the '
    + 'page — being loose is a legitimate state, not an error. A goal belongs to at most one box, and a box holds both '
    + 'practice and work goals. Create/rename/reorder/delete boxes with goal_group_add / goal_group_update / '
    + 'goal_group_order / goal_group_delete; move a goal with goal_update group_id (null unfiles it). Deleting a box '
    + 'never deletes goals: they fall back to loose. Create a box or move goals only when the user asks.',
}

function conflict(document, day, period, slot, requestedBy) {
  const existing = findSlot(document, day, period, slot)
  if (existing === undefined) return undefined
  if (existing.source === 'ai' && existing.status !== 'done') return undefined
  return {
    date: day,
    period,
    slot,
    requestedBy,
    existing: { id: existing.id, title: existing.title, source: existing.source ?? 'user', status: existing.status ?? 'planned' },
    message: `slot ${period}:${slot} on ${day} already holds "${existing.title}"`,
  }
}

function insertion(document, day, period, slot, fields, source) {
  const [defaultStart, defaultEnd] = defaultWindow(period, slot)
  const start = isTime(fields.start) ? fields.start : defaultStart
  const end = isTime(fields.end) && fields.end > start ? fields.end : defaultEnd > start ? defaultEnd : start
  const block = {
    id: randomUUID(),
    period,
    slot,
    start,
    end,
    title: fields.title,
    kind: isKind(fields.kind) ? fields.kind : 'learn',
    goalId: fields.goalId ?? null,
    status: 'planned',
    source,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  ensureDay(document, day).blocks.push(block)
  return block
}

function replaceBlock(target, fields) {
  if (fields.title !== undefined) target.title = fields.title
  if (fields.kind !== undefined && isKind(fields.kind)) target.kind = fields.kind
  if (fields.goalId !== undefined) target.goalId = fields.goalId
  if (fields.note !== undefined) target.note = fields.note
  if (fields.start !== undefined || fields.end !== undefined) {
    const [currentStart, currentEnd] = windowOf(target)
    const start = isTime(fields.start) ? fields.start : currentStart
    const end = isTime(fields.end) && fields.end > start ? fields.end : (currentEnd > start ? currentEnd : start)
    target.start = start
    target.end = end
  }
  target.updatedAt = new Date().toISOString()
}

function removeBlock(document, id) {
  const found = findBlock(document, id)
  if (found === undefined) return false
  const index = found.blocks.indexOf(found.block)
  found.blocks.splice(index, 1)
  return true
}

function scheduleReview(document, block, learned) {
  if (learned.length === 0) return undefined
  const review = {
    id: randomUUID(),
    blockId: block.id,
    title: block.title,
    learned,
    due: addDays(dateString(), REVIEW_GAPS[0]),
    stage: 0,
    done: false,
    createdAt: new Date().toISOString(),
  }
  document.reviews.push(review)
  return review
}

/**
 * One implementation for every caller.
 * @param document - mutable calendar document.
 * @param request - action plus its fields.
 * @param caller - `user` may touch every block; `agent` only empty slots and its own drafts.
 */
function execute(document, request, caller) {
  const action = String(request.action ?? '')
  const today = dateString()

  switch (action) {
    case 'plan': {
      const blocks = Array.isArray(request.blocks) ? request.blocks : []
      if (blocks.length === 0) return { ok: false, code: 'empty_plan', message: 'blocks is required for action plan' }
      // Validate every entry before touching the document: a rejected plan must
      // not leave half of itself behind.
      const entries = []
      for (const entry of blocks) {
        if (!isDay(entry?.date) || !isPeriod(entry?.period) || !isSlot(entry?.slot)) {
          return { ok: false, code: 'invalid_block', message: 'each planned block needs date (YYYY-MM-DD), period, and slot' }
        }
        const title = text(entry.title, 120)
        if (title.length === 0) {
          return { ok: false, code: 'invalid_block', message: `block at ${entry.period}:${entry.slot} on ${entry.date} has no title` }
        }
        entries.push({
          day: entry.date,
          period: entry.period,
          slot: entry.slot,
          title,
          kind: entry.kind,
          goalId: entry.goal_id ?? entry.goalId ?? null,
          start: entry.start,
          end: entry.end,
        })
      }
      const written = []
      const conflicts = []
      for (const entry of entries) {
        const taken = conflict(document, entry.day, entry.period, entry.slot, 'agent')
        if (taken !== undefined) {
          conflicts.push(taken)
          continue
        }
        const existing = findSlot(document, entry.day, entry.period, entry.slot)
        if (existing !== undefined) {
          replaceBlock(existing, { title: entry.title, kind: entry.kind, goalId: entry.goalId, start: entry.start, end: entry.end })
          written.push(publicBlock(existing))
        } else {
          written.push(publicBlock(insertion(document, entry.day, entry.period, entry.slot, {
            title: entry.title,
            kind: entry.kind,
            goalId: entry.goalId,
            start: entry.start,
            end: entry.end,
          }, 'ai')))
        }
      }
      return {
        ok: true,
        action,
        written,
        conflicts,
        message: conflicts.length === 0
          ? `Placed ${written.length} block(s).`
          : `Placed ${written.length} block(s); ${conflicts.length} slot(s) already held the user's own plan and were left untouched.`,
      }
    }

    case 'move': {
      const id = String(request.block_id ?? request.id ?? '')
      const found = findBlock(document, id)
      if (found === undefined) return { ok: false, code: 'not_found', message: `no block ${id}` }
      const day = isDay(request.date) ? request.date : found.day
      const period = isPeriod(request.period) ? request.period : found.block.period
      const slot = isSlot(request.slot) ? request.slot : found.block.slot
      if (caller === 'agent' && found.block.source !== 'ai') {
        return { ok: false, code: 'conflict', message: `"${found.block.title}" is the user's own block; report a conflict instead of moving it` }
      }
      const taken = findSlot(document, day, period, slot)
      if (taken !== undefined && taken.id !== found.block.id) {
        return { ok: false, code: 'conflict', message: `slot ${period}:${slot} on ${day} already holds "${taken.title}"` }
      }
      removeBlock(document, id)
      if (found.block.source === 'routine') {
        // A moved anchor is an ordinary block on that day only.
        found.block.source = 'user'
        delete found.block.routineId
      }
      if (period !== found.block.period || slot !== found.block.slot) {
        // A different slot means a different window; explicit times win.
        if (!isTime(request.start) && !isTime(request.end)) {
          const [from, to] = defaultWindow(period, slot)
          found.block.start = from
          found.block.end = to
        }
      }
      found.block.period = period
      found.block.slot = slot
      found.block.updatedAt = new Date().toISOString()
      ensureDay(document, day).blocks.push(found.block)
      return { ok: true, action, block: publicBlock(found.block), date: day }
    }

    case 'add': {
      const day = isDay(request.date) ? request.date : today
      if (!isPeriod(request.period) || !isSlot(request.slot)) {
        return { ok: false, code: 'invalid_slot', message: 'period and slot are required' }
      }
      const title = text(request.title, 120)
      if (title.length === 0) return { ok: false, code: 'invalid_title', message: 'title is required' }
      const taken = findSlot(document, day, request.period, request.slot)
      if (taken !== undefined) return { ok: false, code: 'conflict', message: `slot ${request.period}:${request.slot} on ${day} already holds "${taken.title}"` }
      const block = insertion(document, day, request.period, request.slot, {
        title,
        kind: request.kind,
        goalId: request.goal_id ?? request.goalId,
        start: request.start,
        end: request.end,
      }, caller === 'agent' ? 'ai' : 'user')
      return { ok: true, action, block: publicBlock(block), date: day }
    }

    case 'edit': {
      const found = findBlock(document, String(request.block_id ?? request.id ?? ''))
      if (found === undefined) return { ok: false, code: 'not_found', message: 'block not found' }
      if (caller === 'agent' && found.block.source !== 'ai') {
        return { ok: false, code: 'conflict', message: `"${found.block.title}" is the user's own block; it is not yours to edit` }
      }
      if (found.block.source === 'routine') {
        found.block.source = 'user'
        delete found.block.routineId
      }
      replaceBlock(found.block, {
        title: request.title === undefined ? undefined : text(request.title, 120),
        kind: request.kind,
        // An explicit null clears the tag; an absent field keeps the current goal.
        goalId: Object.hasOwn(request, 'goal_id') ? request.goal_id : request.goalId,
        note: request.note === undefined ? undefined : text(request.note, 500),
        start: request.start,
        end: request.end,
      })
      return { ok: true, action, block: publicBlock(found.block), date: found.day }
    }

    case 'delete': {
      const found = findBlock(document, String(request.block_id ?? request.id ?? ''))
      if (found === undefined) return { ok: false, code: 'not_found', message: 'block not found' }
      if (caller === 'agent' && found.block.source !== 'ai') {
        return { ok: false, code: 'conflict', message: `"${found.block.title}" is the user's own block; it is not yours to delete` }
      }
      if (found.block.source === 'routine' && typeof found.block.routineId === 'string') {
        ensureDay(document, found.day).skips.push(found.block.routineId)
        removeBlock(document, found.block.id)
        return { ok: true, action, date: found.day, message: 'Skipped this fixed block for that day only.' }
      }
      removeBlock(document, found.block.id)
      return { ok: true, action, deleted: found.block.id }
    }

    case 'complete': {
      const found = findBlock(document, String(request.block_id ?? request.id ?? ''))
      if (found === undefined) return { ok: false, code: 'not_found', message: 'block not found' }
      const learned = text(request.learned, 500)
      found.block.status = 'done'
      found.block.doneAt = new Date().toISOString()
      if (learned.length > 0) found.block.note = learned
      const review = scheduleReview(document, found.block, learned)
      return {
        ok: true,
        action,
        block: publicBlock(found.block),
        ...(review === undefined ? {} : { review: { id: review.id, due: review.due, stage: review.stage } }),
        message: review === undefined
          ? 'Completed. Add one line about what you learned and it becomes a spaced review.'
          : `Completed and scheduled for review on ${review.due}.`,
      }
    }

    case 'reopen': {
      const found = findBlock(document, String(request.block_id ?? request.id ?? ''))
      if (found === undefined) return { ok: false, code: 'not_found', message: 'block not found' }
      found.block.status = 'planned'
      delete found.block.doneAt
      return { ok: true, action, block: publicBlock(found.block) }
    }

    case 'record_add': {
      const found = findBlock(document, String(request.block_id ?? request.id ?? ''))
      if (found === undefined) return { ok: false, code: 'not_found', message: 'block not found' }
      const body = text(request.text, 2000)
      if (body.length === 0) return { ok: false, code: 'invalid_text', message: 'text is required for a record' }
      // `at` is only supplied by the panel's undo, so restoring a deleted entry
      // returns to its original place instead of jumping to the end.
      const at = isRecordTime(request.at) ? request.at : new Date().toISOString()
      const record = { id: randomUUID(), at, text: body, source: caller === 'agent' ? 'ai' : 'user' }
      const records = Array.isArray(found.block.records) ? found.block.records : []
      let index = records.length
      while (index > 0 && String(records[index - 1].at) > at) index -= 1
      records.splice(index, 0, record)
      found.block.records = records.slice(-MAX_RECORDS)
      found.block.updatedAt = new Date().toISOString()
      return { ok: true, action, record: publicRecord(record), block: publicBlock(found.block), date: found.day }
    }

    case 'record_delete': {
      const found = findBlock(document, String(request.block_id ?? request.id ?? ''))
      if (found === undefined) return { ok: false, code: 'not_found', message: 'block not found' }
      const records = Array.isArray(found.block.records) ? found.block.records : []
      const index = records.findIndex(record => record.id === String(request.record_id ?? request.id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'record not found' }
      if (caller === 'agent' && records[index].source !== 'ai') {
        return { ok: false, code: 'conflict', message: 'that record was written by the user; report it instead of deleting it' }
      }
      const [record] = records.splice(index, 1)
      if (records.length === 0) delete found.block.records
      found.block.updatedAt = new Date().toISOString()
      return { ok: true, action, record: publicRecord(record), block: publicBlock(found.block), date: found.day }
    }

    case 'record_edit': {
      const found = findBlock(document, String(request.block_id ?? request.id ?? ''))
      if (found === undefined) return { ok: false, code: 'not_found', message: 'block not found' }
      const records = Array.isArray(found.block.records) ? found.block.records : []
      const index = records.findIndex(record => record.id === String(request.record_id ?? request.id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'record not found' }
      if (caller === 'agent' && records[index].source !== 'ai') {
        return { ok: false, code: 'conflict', message: 'that record was written by the user; report it instead of editing it' }
      }
      const body = text(request.text, 2000)
      if (body.length === 0) return { ok: false, code: 'invalid_text', message: 'text is required for a record' }
      const previous = publicRecord(records[index])
      // Editing changes the words, not the moment the entry was first written.
      records[index].text = body
      found.block.updatedAt = new Date().toISOString()
      return { ok: true, action, record: publicRecord(records[index]), previous, block: publicBlock(found.block), date: found.day }
    }

    case 'review_done': {
      const id = String(request.review_id ?? request.id ?? '')
      const index = document.reviews.findIndex(item => item.id === id)
      if (index < 0) return { ok: false, code: 'not_found', message: 'review not found' }
      const item = document.reviews[index]
      const nextStage = (item.stage ?? 0) + 1
      if (nextStage >= REVIEW_GAPS.length) {
        document.reviews.splice(index, 1)
        return { ok: true, action, finished: true, message: 'Review finished.' }
      }
      item.stage = nextStage
      // Space from the day the review was actually due, so an early review keeps
      // the intended interval instead of compressing it; a late one restarts
      // from today rather than stacking overdue days.
      item.due = addDays(item.due > today ? item.due : today, REVIEW_GAPS[nextStage])
      return { ok: true, action, review: { id: item.id, due: item.due, stage: item.stage } }
    }

    case 'goal_add': {
      const title = text(request.title, 120)
      if (title.length === 0) return { ok: false, code: 'invalid_title', message: 'title is required' }
      const goal = {
        id: randomUUID(),
        title,
        note: text(request.note, 300),
        // A new goal picks a free palette colour instead of the same blue as
        // everything else; an explicit colour still wins.
        color: isColor(request.color) ? request.color : nextGoalColor(document),
        createdAt: new Date().toISOString(),
        archived: false,
        groupId: null,
        order: null,
      }
      // Tracking is optional at creation. An explicit `track_days` starts it;
      // `tracking: true` takes the default cadence, and so does the legacy
      // `goal_kind: "work"` — an older caller that says "work" meant exactly
      // "this is the one I push forward", which is what tracking is.
      const askedKind = request.goal_kind ?? request.kind
      if (askedKind !== undefined && !isGoalKind(askedKind)) {
        return { ok: false, code: 'invalid_goal_kind', message: `goal kind must be one of ${GOAL_KINDS.join(', ')}` }
      }
      const every = trackDaysOf(request.track_days ?? request.tracking?.every)
      const wantsTrack = request.tracking !== false
        && (every !== null || request.tracking === true || request.tracking?.enabled === true || askedKind === 'work')
      if (wantsTrack) goal.tracking = { every: every ?? DEFAULT_TRACK_DAYS, since: today }
      // Filing a brand-new goal into a box is one step, not a create-then-move.
      if (request.group_id !== undefined && request.group_id !== null && request.group_id !== '') {
        const group = document.goalGroups.find(candidate => candidate.id === String(request.group_id))
        if (group === undefined) return { ok: false, code: 'not_found', message: 'goal group not found' }
        goal.groupId = group.id
      }
      resetGoalProgress(goal)
      // A goal can be created with its starting state already written down.
      if (request.progress !== undefined) {
        goal.progress = markdown(request.progress, MAX_IDEA_BYTES)
        goal.progressUpdatedAt = new Date().toISOString()
      }
      if (request.blockers !== undefined) goal.blockers = markdown(request.blockers, MAX_IDEA_BYTES)
      if (request.goal_done !== undefined) {
        goal.done = request.goal_done === true
        if (goal.done === true) goal.finishedAt = today
        else delete goal.finishedAt
      }
      document.goals.push(goal)
      return { ok: true, action, goal: presentGoal(document, goal, today) }
    }

    case 'goal_update': {
      const id = String(request.goal_id ?? request.id ?? '')
      const goal = document.goals.find(candidate => candidate.id === id)
      if (goal === undefined) return { ok: false, code: 'not_found', message: 'goal not found' }
      if (request.title !== undefined) goal.title = text(request.title, 120)
      if (request.note !== undefined) goal.note = text(request.note, 300)
      // A colour is a hex string; anything else keeps the current one rather
      // than painting every block of this goal with an invalid CSS value.
      if (request.color !== undefined && isColor(request.color)) goal.color = request.color
      if (request.archived !== undefined) goal.archived = request.archived === true
      // Filing: `group_id: null` (or "") unfiles a goal, which is a real choice —
      // not every goal needs a box, and leaving one loose must stay possible.
      if (Object.hasOwn(request, 'group_id')) {
        const asked = request.group_id
        if (asked === null || asked === '') {
          goal.groupId = null
        } else {
          const group = document.goalGroups.find(candidate => candidate.id === String(asked))
          if (group === undefined) return { ok: false, code: 'not_found', message: 'goal group not found' }
          goal.groupId = group.id
        }
      }
      if (Object.hasOwn(request, 'order')) goal.order = Number.isFinite(request.order) ? request.order : null
      // The two snapshots are overwritten in place: they are "where it stands now",
      // not a log. Writing either one stamps the moment it was brought up to date.
      if (request.progress !== undefined) {
        goal.progress = markdown(request.progress, MAX_IDEA_BYTES)
        goal.progressUpdatedAt = new Date().toISOString()
      }
      if (request.blockers !== undefined) goal.blockers = markdown(request.blockers, MAX_IDEA_BYTES)
      /**
       * Tracking replaces "kind" as the thing the user chooses. Three inputs, all
       * optional, in decreasing explicitness:
       *   track_days: N        start tracking every N days (null / 0 stops it)
       *   tracking.every: N    the same, as an object
       *   tracking: false      stop tracking, keep everything else
       * `touch: true` is the other direction — "I pushed this forward today".
       * It is a fact, not a judgement, so it moves `lastTouch` and nothing else.
       */
      if (request.touch === true) goal.touchAt = today
      const trackingGiven = request.track_days !== undefined
        || request.tracking !== undefined
        || (request.goal_kind !== undefined || request.kind !== undefined)
      if (trackingGiven) {
        const askedKind = request.goal_kind ?? request.kind
        if (askedKind !== undefined && !isGoalKind(askedKind)) {
          return { ok: false, code: 'invalid_goal_kind', message: `goal kind must be one of ${GOAL_KINDS.join(', ')}` }
        }
        const explicitOff = request.tracking === false || request.track_days === null || request.track_days === 0
        const askedEvery = trackDaysOf(
          request.track_days ?? (typeof request.tracking === 'object' ? request.tracking?.every : undefined),
        )
        const wantsTrack = !explicitOff && (askedEvery !== null
          || request.tracking === true || request.tracking?.enabled === true
          || askedKind === 'work')
        if (wantsTrack) {
          const every = askedEvery ?? trackDaysOf(goal.tracking?.every) ?? DEFAULT_TRACK_DAYS
          // An existing cadence keeps its start so "since" does not reset when
          // only the interval is retuned.
          goal.tracking = { every, since: goal.tracking?.since ?? today }
        } else if (askedKind === 'practice' || explicitOff) {
          // Turning tracking off leaves the history behind: the timeline, the
          // progress page and the completed blocks all stay.
          delete goal.tracking
        }
      }
      // Closing is not a work-only idea: a practice that the user stopped doing
      // is finished too, and it must be able to say so without being archived
      // off the page.
      if (request.goal_done !== undefined) {
        goal.done = request.goal_done === true
        if (goal.done === true) goal.finishedAt = today
        else delete goal.finishedAt
      }
      return { ok: true, action, goal: presentGoal(document, goal, today) }
    }

    case 'goal_group_add': {
      const title = text(request.title, 60)
      if (title.length === 0) return { ok: false, code: 'invalid_title', message: 'title is required' }
      const group = {
        id: randomUUID(),
        title,
        icon: text(request.icon_text ?? request.icon, 8),
        order: null,
        // Absent means "let the panel decide from activity"; see publicGoalGroup.
        collapsed: typeof request.collapsed === 'boolean' ? request.collapsed : null,
        createdAt: new Date().toISOString(),
      }
      // New boxes append; an explicit order lets the panel insert at a position.
      if (Number.isFinite(request.order)) group.order = request.order
      document.goalGroups.push(group)
      return { ok: true, action, group: publicGoalGroup(document, group) }
    }

    case 'goal_group_update': {
      const id = String(request.group_id ?? request.id ?? '')
      const group = document.goalGroups.find(candidate => candidate.id === id)
      if (group === undefined) return { ok: false, code: 'not_found', message: 'goal group not found' }
      if (request.title !== undefined) {
        const title = text(request.title, 60)
        if (title.length === 0) return { ok: false, code: 'invalid_title', message: 'title is required' }
        group.title = title
      }
      if (request.icon_text !== undefined || request.icon !== undefined) {
        group.icon = text(request.icon_text ?? request.icon, 8)
      }
      if (Object.hasOwn(request, 'collapsed')) {
        group.collapsed = typeof request.collapsed === 'boolean' ? request.collapsed : null
      }
      if (Object.hasOwn(request, 'order')) group.order = Number.isFinite(request.order) ? request.order : null
      return { ok: true, action, group: publicGoalGroup(document, group) }
    }

    case 'goal_group_delete': {
      const id = String(request.group_id ?? request.id ?? '')
      const index = document.goalGroups.findIndex(candidate => candidate.id === id)
      if (index < 0) return { ok: false, code: 'not_found', message: 'goal group not found' }
      const [group] = document.goalGroups.splice(index, 1)
      // Deleting a box frees its goals; it never deletes them.
      const freed = []
      for (const goal of document.goals) {
        if (goal.groupId !== group.id) continue
        goal.groupId = null
        freed.push(goal.id)
      }
      return { ok: true, action, group: { id: group.id, title: group.title }, freed }
    }

    case 'goal_group_order': {
      // One call reorders the whole shelf: the panel sends the ids top to bottom.
      const ids = Array.isArray(request.group_ids) ? request.group_ids.map(String) : []
      if (ids.length === 0) return { ok: false, code: 'invalid_order', message: 'group_ids is required' }
      const known = new Set(document.goalGroups.map(group => group.id))
      for (const id of ids) {
        if (!known.has(id)) return { ok: false, code: 'not_found', message: `goal group ${id} not found` }
      }
      ids.forEach((id, position) => {
        const group = document.goalGroups.find(candidate => candidate.id === id)
        group.order = position
      })
      // Anything not mentioned keeps a stable place after the listed ones.
      const listed = new Set(ids)
      let tail = ids.length
      for (const group of document.goalGroups) {
        if (listed.has(group.id)) continue
        group.order = tail
        tail += 1
      }
      return {
        ok: true,
        action,
        groups: document.goalGroups
          .slice()
          .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
          .map(group => publicGoalGroup(document, group)),
      }
    }

    case 'goal_progress': {
      const id = String(request.goal_id ?? request.id ?? '')
      const goal = document.goals.find(candidate => candidate.id === id)
      if (goal === undefined) return { ok: false, code: 'not_found', message: 'goal not found' }
      const body = markdown(request.text, MAX_IDEA_BYTES)
      if (body.trim().length === 0) return { ok: false, code: 'invalid_text', message: 'text is required for a progress entry' }
      const asked = request.entry_kind ?? request.goal_entry_kind ?? request.kind
      if (asked !== undefined && !isGoalEntryKind(asked)) {
        return { ok: false, code: 'invalid_entry_kind', message: `entry kind must be one of ${GOAL_ENTRY_KINDS.join(', ')}` }
      }
      const entryKind = isGoalEntryKind(asked) ? asked : 'progress'
      // `at` is only supplied by the panel's undo, so a restored entry returns to
      // its original place in the timeline instead of jumping to the end.
      const at = isRecordTime(request.at) ? request.at : new Date().toISOString()
      const entry = { id: randomUUID(), at, kind: entryKind, text: body, source: caller === 'agent' ? 'ai' : 'user' }
      const log = Array.isArray(goal.progressLog) ? goal.progressLog : []
      let index = log.length
      while (index > 0 && String(log[index - 1].at) > at) index -= 1
      log.splice(index, 0, entry)
      // Over the cap, drop the oldest entry that is NOT the one just written: a
      // restored entry lands at the front of the log, and slicing the tail would
      // throw away exactly what the undo meant to bring back.
      while (log.length > MAX_GOAL_LOG) log.splice(log.indexOf(entry) === 0 ? 1 : 0, 1)
      goal.progressLog = log
      // Writing a dated blocker entry also refreshes the "current blocker" line if
      // the caller asked for it, so one message can keep both surfaces honest.
      if (request.set_blocker === true) {
        goal.blockers = body
        goal.progressUpdatedAt = at
      }
      return { ok: true, action, goal: presentGoal(document, goal), entry: publicGoalEntry(entry) }
    }

    case 'goal_progress_edit': {
      const id = String(request.goal_id ?? request.id ?? '')
      const goal = document.goals.find(candidate => candidate.id === id)
      if (goal === undefined) return { ok: false, code: 'not_found', message: 'goal not found' }
      const log = Array.isArray(goal.progressLog) ? goal.progressLog : []
      const index = log.findIndex(entry => entry.id === String(request.entry_id ?? request.record_id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'progress entry not found' }
      const body = markdown(request.text, MAX_IDEA_BYTES)
      if (body.trim().length === 0) return { ok: false, code: 'invalid_text', message: 'text is required for a progress entry' }
      if (isGoalEntryKind(request.entry_kind ?? request.goal_entry_kind)) {
        log[index].kind = request.entry_kind ?? request.goal_entry_kind
      }
      const previous = publicGoalEntry(log[index])
      // Editing changes the words, not the moment the entry was first written.
      log[index].text = body
      goal.progressLog = log
      return { ok: true, action, goal: presentGoal(document, goal), entry: publicGoalEntry(log[index]), previous }
    }

    case 'goal_progress_delete': {
      const id = String(request.goal_id ?? request.id ?? '')
      const goal = document.goals.find(candidate => candidate.id === id)
      if (goal === undefined) return { ok: false, code: 'not_found', message: 'goal not found' }
      const log = Array.isArray(goal.progressLog) ? goal.progressLog : []
      const index = log.findIndex(entry => entry.id === String(request.entry_id ?? request.record_id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'progress entry not found' }
      const [entry] = log.splice(index, 1)
      goal.progressLog = log
      return { ok: true, action, goal: presentGoal(document, goal), entry: publicGoalEntry(entry) }
    }

    case 'goal_idea': {
      const id = String(request.goal_id ?? request.id ?? '')
      const goal = document.goals.find(candidate => candidate.id === id)
      if (goal === undefined) return { ok: false, code: 'not_found', message: 'goal not found' }
      // `text` keeps its leading/trailing newlines only as far as the user typed
      // them: an idea is prose (often markdown), not a label.
      const body = markdown(request.text, MAX_IDEA_BYTES)
      if (body.trim().length === 0) return { ok: false, code: 'invalid_text', message: 'text is required for an idea' }
      const ideas = Array.isArray(goal.ideas) ? goal.ideas : []
      // A new idea lands on top: the shelf is a scratch pad, and the freshest
      // thought is the one being chewed on, so it takes the lowest order. An
      // explicit `order` / `at` is what the panel's undo sends, so a restored idea
      // returns to where it was instead of jumping to the top.
      const idea = {
        id: randomUUID(),
        text: body,
        done: request.done === true,
        order: Number.isFinite(request.order)
          ? request.order
          : ideas.reduce((low, item) => Math.min(low, item.order), 0) - 1,
        at: isRecordTime(request.at) ? request.at : new Date().toISOString(),
        source: caller === 'agent' ? 'ai' : 'user',
      }
      ideas.push(idea)
      goal.ideas = ideas.slice(-MAX_GOAL_IDEAS)
      return { ok: true, action, goal: presentGoal(document, goal), idea: publicIdea(idea) }
    }

    case 'goal_idea_edit': {
      const id = String(request.goal_id ?? request.id ?? '')
      const goal = document.goals.find(candidate => candidate.id === id)
      if (goal === undefined) return { ok: false, code: 'not_found', message: 'goal not found' }
      const ideas = Array.isArray(goal.ideas) ? goal.ideas : []
      const index = ideas.findIndex(idea => idea.id === String(request.idea_id ?? request.entry_id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'idea not found' }
      const body = request.text === undefined ? null : markdown(request.text, MAX_IDEA_BYTES)
      if (body !== null && body.trim().length === 0) {
        return { ok: false, code: 'invalid_text', message: 'an idea cannot be blanked' }
      }
      const previous = publicIdea(ideas[index])
      if (body !== null) ideas[index].text = body
      // `done` marks an idea as used up (adopted, or dropped): it leaves the live
      // list but stays on the shelf, because "I already thought of that" is worth
      // keeping. Editing the text never changes it.
      if (request.done !== undefined) ideas[index].done = request.done === true
      // Reordering is explicit; the panel sends the sibling it was dropped after.
      if (Number.isFinite(request.order)) ideas[index].order = request.order
      goal.ideas = ideas
      return { ok: true, action, goal: presentGoal(document, goal), idea: publicIdea(ideas[index]), previous }
    }

    case 'goal_idea_delete': {
      const id = String(request.goal_id ?? request.id ?? '')
      const goal = document.goals.find(candidate => candidate.id === id)
      if (goal === undefined) return { ok: false, code: 'not_found', message: 'goal not found' }
      const ideas = Array.isArray(goal.ideas) ? goal.ideas : []
      const index = ideas.findIndex(idea => idea.id === String(request.idea_id ?? request.entry_id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'idea not found' }
      const [idea] = ideas.splice(index, 1)
      goal.ideas = ideas
      return { ok: true, action, goal: presentGoal(document, goal), idea: publicIdea(idea) }
    }

    case 'pool_add': {
      const title = text(request.title, 120)
      if (title.length === 0) return { ok: false, code: 'invalid_title', message: 'title is required' }
      const item = {
        id: randomUUID(),
        title,
        kind: isKind(request.kind) ? request.kind : 'learn',
        goalId: request.goal_id ?? null,
        addedAt: new Date().toISOString(),
      }
      document.pool.push(item)
      return { ok: true, action, poolItem: item }
    }

    case 'pool_take': {
      const index = document.pool.findIndex(item => item.id === String(request.pool_id ?? request.id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'pool item not found' }
      const item = document.pool[index]
      const day = isDay(request.date) ? request.date : today
      // A backlog item usually has no slot yet: give it the day's first free one.
      // An explicit period/slot still wins, and a full day is reported honestly.
      let period = isPeriod(request.period) ? request.period : null
      let slot = isSlot(request.slot) ? request.slot : null
      if (period === null || slot === null) {
        const free = firstFreeSlot(document, day)
        if (free === undefined) {
          return { ok: false, code: 'day_full', message: `${day} has no free slot` }
        }
        period = free.period
        slot = free.slot
      }
      const taken = findSlot(document, day, period, slot)
      if (taken !== undefined) return { ok: false, code: 'conflict', message: `slot on ${day} already holds "${taken.title}"` }
      const block = insertion(document, day, period, slot, {
        title: item.title,
        kind: item.kind,
        goalId: item.goalId,
      }, caller === 'agent' ? 'ai' : 'user')
      document.pool.splice(index, 1)
      return { ok: true, action, block: publicBlock(block), date: day }
    }

    case 'pool_delete': {
      const index = document.pool.findIndex(item => item.id === String(request.pool_id ?? request.id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'pool item not found' }
      document.pool.splice(index, 1)
      return { ok: true, action }
    }

    case 'routine_add': {
      const title = text(request.title, 120)
      if (title.length === 0) return { ok: false, code: 'invalid_title', message: 'title is required' }
      if (!isPeriod(request.period) || !isSlot(request.slot)) {
        return { ok: false, code: 'invalid_slot', message: 'period and slot are required' }
      }
      const routine = {
        id: randomUUID(),
        title,
        period: request.period,
        slot: request.slot,
        kind: isKind(request.kind) ? request.kind : 'learn',
        goalId: request.goal_id ?? null,
        enabled: true,
        createdAt: new Date().toISOString(),
      }
      document.routines.push(routine)
      materializeRoutines(document, today, addDays(today, 13))
      return { ok: true, action, routine: publicRoutine(routine) }
    }

    case 'routine_delete': {
      const index = document.routines.findIndex(item => item.id === String(request.routine_id ?? request.id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'routine not found' }
      const routine = document.routines[index]
      document.routines.splice(index, 1)
      for (const [day, value] of Object.entries(document.days)) {
        if (day < today) continue
        value.blocks = value.blocks.filter(block =>
          !(block.source === 'routine' && block.routineId === routine.id && block.status !== 'done'))
      }
      return { ok: true, action }
    }

    case 'body_done': {
      const day = isDay(request.date) ? request.date : today
      const template = bodyTemplate(day)
      const asked = typeof request.body_id === 'string' ? request.body_id : template.id
      if (asked !== template.id) {
        return { ok: false, code: 'invalid_body_id', message: `today's movement is ${template.id}` }
      }
      const level = request.level === 'light' ? 'light' : 'normal'
      const log = document.body.log
      log[day] ??= { done: [] }
      const existing = log[day].done.findIndex(entry => entry.id === asked)
      const undo = request.done === false || existing >= 0
      if (undo) log[day].done = log[day].done.filter(entry => entry.id !== asked)
      else log[day].done.push({ id: asked, level, at: new Date().toISOString() })
      if (!isDay(document.body.start)) document.body.start = day
      return { ok: true, action, date: day, body: bodyPlan(document, day) }
    }

    case 'body_goal': {
      // The long-term aim the daily doses build toward. One line is enough; it is
      // not a plan and nobody derives targets from it automatically.
      document.body.goal = text(request.text ?? request.title, 160)
      return { ok: true, action, goal: document.body.goal }
    }

    case 'note_add': {
      const body = text(request.text, 2000)
      if (body.length === 0) return { ok: false, code: 'invalid_note', message: 'text is required' }
      const day = isDay(request.date) ? request.date : today
      const topic = normalizeTopic({ kind: request.topic_kind, id: request.topic_id })
      if (topic !== null && topicMissing(document, topic)) {
        return { ok: false, code: 'not_found', message: 'topic does not exist' }
      }
      const note = {
        id: randomUUID(),
        day,
        at: new Date().toISOString(),
        text: body,
        kind: isNoteKind(request.kind) ? request.kind : 'memo',
        topic,
      }
      document.notes.push(note)
      if (document.notes.length > 500) document.notes.splice(0, document.notes.length - 500)
      return { ok: true, action, note }
    }

    case 'note_topic': {
      const note = document.notes.find(candidate => candidate.id === String(request.note_id ?? request.id ?? ''))
      if (note === undefined) return { ok: false, code: 'not_found', message: 'note not found' }
      const topic = normalizeTopic({ kind: request.topic_kind, id: request.topic_id })
      // "inbox" is expressed by clearing the topic; a malformed pair is an error,
      // not a silent move back to the inbox.
      if (topic === null) {
        if (request.topic_kind !== undefined && request.topic_kind !== null) {
          return { ok: false, code: 'invalid_topic', message: 'topic_kind must be goal or collection' }
        }
        note.topic = null
        return { ok: true, action, note }
      }
      if (topicMissing(document, topic)) {
        return { ok: false, code: 'not_found', message: 'topic does not exist' }
      }
      note.topic = topic
      return { ok: true, action, note }
    }

    case 'collection_add': {
      const title = text(request.title, 80)
      if (title.length === 0) return { ok: false, code: 'invalid_title', message: 'title is required' }
      const existing = document.collections.find(item => item.title === title)
      if (existing !== undefined) return { ok: true, action, collection: existing, existing: true }
      const collection = { id: randomUUID(), title, createdAt: new Date().toISOString() }
      document.collections.push(collection)
      return { ok: true, action, collection }
    }

    case 'collection_delete': {
      const index = document.collections.findIndex(item =>
        item.id === String(request.collection_id ?? request.id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'collection not found' }
      const [collection] = document.collections.splice(index, 1)
      // Notes survive their bucket: they fall back to the inbox rather than vanish.
      for (const note of document.notes) {
        if (note.topic?.kind === 'collection' && note.topic.id === collection.id) note.topic = null
      }
      return { ok: true, action, collection }
    }

    case 'note_delete': {
      const index = document.notes.findIndex(note => note.id === String(request.note_id ?? request.id ?? ''))
      if (index < 0) return { ok: false, code: 'not_found', message: 'note not found' }
      const [note] = document.notes.splice(index, 1)
      return { ok: true, action, note }
    }

    default:
      return { ok: false, code: 'unknown_action', message: `unknown action ${JSON.stringify(action)}` }
  }
}

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

function methodNotAllowed(res, allow) {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.end()
}

/** Bounded UTF-8 body read; `null` past the ceiling with the stream drained. */
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

/** The composition's connection service: the trust fence shared with /api. */
function connectionOf(ctx) {
  // Optional service: `ctx.connection` throws unless injected, so read it through
  // the non-throwing accessor and treat an absent carrier as a local-only server.
  return ctx.get('connection')
}

function rejected(ctx, req, res) {
  const connection = connectionOf(ctx)
  if (connection === undefined || typeof connection.requestRejection !== 'function') return false
  const rejection = connection.requestRejection(req)
  if (rejection === undefined) return false
  res.statusCode = rejection
  res.end()
  return true
}

function parseWindow(url) {
  const today = dateString()
  const from = isDay(url.searchParams.get('from') ?? '') ? url.searchParams.get('from') : today
  const to = isDay(url.searchParams.get('to') ?? '') ? url.searchParams.get('to') : addDays(from, 6)
  return from <= to ? { from, to } : { from: to, to: from }
}

const READ_DESCRIPTION = [
  'Read the user\'s day calendar: 6 fixed blocks per day (morning/afternoon/evening, 2 slots each),',
  'each with a real clock window (see windows: e.g. 09:00-10:30). Returns each day\'s blocks and its',
  'still-empty slot keys, the active goals, the backlog pool, the spaced reviews due today,',
  'today\'s prescribed movement (body) with this week\'s totals and the user\'s long-term aim,',
  'and the user\'s recent quick notes. A block may carry records: timestamped entries the user wrote',
  'inside that block (see rules.blockRecords). Each goal also carries its progress page (progress, blockers,',
  'progressLog — see rules.goalProgress) and its idea shelf (ideas, ideaOpen — see rules.goalIdeas).',
  'Call this before planning; a plan that ignores occupied slots and due reviews wastes the user\'s day.',
].join(' ')

const WRITE_DESCRIPTION = [
  'Change the user\'s day calendar. action=plan places blocks into empty slots only and reports',
  'the slots the user already filled as conflicts instead of overwriting them (your own planned',
  'drafts, source "ai", may be replaced). action=move/edit/delete accept block_id and refuse the',
  'user\'s own blocks. action=complete takes block_id plus learned (one line); that line becomes',
  'a spaced review. action=review_done takes review_id. goal_add/goal_update manage goals: a goal may be',
  'tracked (track_days / tracking.every, a cadence in days) and goal_update touch: true records "I pushed',
  'this forward today"; tracking: false stops it. There are no rounds: never report a round number.',
  'goal_done finishes ANY goal, and it stays on the page until archived.',
  'Every goal has a colour, and blocks tagged with it borrow that colour. pool_add/pool_take/pool_delete manage the backlog pool.',
  'A goal also keeps a progress page: progress and blockers are overwritable snapshots, and goal_progress appends a dated',
  'entry (kind "progress" / "blocker" / "note"). goal_progress_edit / goal_progress_delete rewrite or remove one entry.',
  'goal_idea adds an idea to a goal, goal_idea_edit marks it used up (done) / rewrites / reorders it, goal_idea_delete drops it.',
  'Goals can be filed into boxes: goal_group_add / goal_group_update / goal_group_delete / goal_group_order manage the',
  'boxes, and goal_update group_id moves a goal between them (null leaves it loose). A box holds both kinds of goal.',
  'body_done records today\'s prescribed movement as done (or undone); body_goal sets the long-term aim.',
  'note_add/note_topic/note_delete manage the user\'s quick notes, which can be filed under a goal or a free',
  'collection (collection_add/collection_delete). record_add/record_edit/record_delete manage the log inside one block:',
  'the timestamped entries the user writes while doing that block (block_id plus text / record_id). record_edit keeps',
  'the original timestamp and changes only the text.',
].join(' ')

/**
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  const store = createStore(documentPath())

  const stateFor = (from, to) => store.mutateIfChanged(document => {
    const changed = materializeRoutines(document, from, to)
    return { changed, value: { ok: true, state: buildState(document, from, to) } }
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler: async (req, res) => {
      try {
        if (rejected(ctx, req, res)) return
        if (req.method === 'GET' || req.method === 'HEAD') {
          const url = new URL(String(req.url), 'http://localhost')
          const { from, to } = parseWindow(url)
          sendJson(res, 200, await stateFor(from, to))
          return
        }
        if (req.method !== 'POST') {
          methodNotAllowed(res, 'GET, POST')
          return
        }
        const body = await readBody(req)
        if (body === null) {
          sendJson(res, 413, { ok: false, code: 'body_too_large', message: 'request body is too large' })
          return
        }
        let request
        try {
          request = JSON.parse(body)
        } catch {
          sendJson(res, 400, { ok: false, code: 'bad_json', message: 'request body must be JSON' })
          return
        }
        if (request === null || typeof request !== 'object' || Array.isArray(request)) {
          sendJson(res, 400, { ok: false, code: 'bad_json', message: 'request body must be an object' })
          return
        }
        const result = await store.mutate(document => execute(document, request, 'user'))
        sendJson(res, result.ok === false ? 409 : 200, result)
      } catch (error) {
        ctx.get('logger')?.warn?.(`dsh-calendar: ${error?.stack ?? error}`)
        sendJson(res, 500, { ok: false, code: 'internal', message: String(error?.message ?? error) })
      }
    },
  }), `dsh-calendar: ${ROUTE}`)

  ctx.effect(() => ctx.tools.register({
    name: 'calendar_read',
    description: READ_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        from: { type: 'string', description: 'First day, YYYY-MM-DD. Defaults to today.' },
        to: { type: 'string', description: 'Last day, YYYY-MM-DD. Defaults to six days after from.' },
      },
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const today = dateString()
      const from = isDay(args?.from) ? args.from : today
      const to = isDay(args?.to) ? args.to : addDays(from, 6)
      const start = from <= to ? from : to
      const end = from <= to ? to : from
      return store.mutateIfChanged(document => {
        const changed = materializeRoutines(document, start, end)
        // The panel gets the whole timeline; the model gets a bounded tail so a
        // long-running goal cannot flood every read with its history.
        const state = buildState(document, start, end)
        const goals = state.goals.map(goal => ({
          ...goal,
          progressLog: goal.progressLog.slice(-READ_GOAL_LOG),
          progressLogTotal: goal.progressLog.length,
          // Ideas are short and individually meaningful, so the model reads them
          // all; the count says how many hold up under the cap.
          ideas: goal.ideas.slice(-READ_GOAL_IDEAS),
          ideasTotal: goal.ideas.length,
        }))
        return { changed, value: { ...state, goals, rules: RULES } }
      })
    },
  }), 'dsh-calendar: calendar_read')

  ctx.effect(() => ctx.tools.register({
    name: 'calendar_write',
    description: WRITE_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['plan', 'move', 'add', 'edit', 'delete', 'complete', 'reopen', 'review_done',
            'goal_add', 'goal_update', 'goal_progress', 'goal_progress_edit', 'goal_progress_delete',
            'goal_idea', 'goal_idea_edit', 'goal_idea_delete',
            'goal_group_add', 'goal_group_update', 'goal_group_delete', 'goal_group_order',
            'pool_add', 'pool_take', 'pool_delete', 'routine_add', 'routine_delete',
            'body_done', 'body_goal', 'note_add', 'note_topic', 'note_delete', 'collection_add', 'collection_delete',
            'record_add', 'record_edit', 'record_delete'],
          description: 'Which calendar change to apply.',
        },
        blocks: {
          type: 'array',
          description: 'action=plan: entries {date, period, slot, title, kind?, goal_id?}. Only empty slots are written.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              date: { type: 'string' },
              period: { type: 'string', enum: PERIODS },
              slot: { type: 'integer', enum: SLOT_INDEXES },
              title: { type: 'string' },
              kind: { type: 'string', enum: KINDS },
              goal_id: { type: 'string' },
              start: { type: 'string', description: 'Optional HH:MM start inside the slot window.' },
              end: { type: 'string', description: 'Optional HH:MM end inside the slot window.' },
            },
          },
        },
        block_id: { type: 'string', description: 'Target block for move/edit/delete/complete/reopen/record_add/record_edit/record_delete.' },
        record_id: { type: 'string', description: 'action=record_edit/record_delete: the block record to change or remove.' },
        review_id: { type: 'string', description: 'Target review for review_done.' },
        goal_id: { type: 'string', description: 'Target goal for goal_update / goal_progress / goal_progress_edit / goal_progress_delete / goal_idea / goal_idea_edit / goal_idea_delete; the goal to attach where a block or pool item is created.' },
        group_id: {
          type: 'string',
          description: 'Goal box: action=goal_add files the new goal into it; action=goal_update moves the goal there, or null/" " leaves it loose. action=goal_group_update/goal_group_delete target the box.',
        },
        group_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'action=goal_group_order: every box id, top to bottom.',
        },
        collapsed: {
          type: 'boolean',
          description: 'action=goal_group_add/goal_group_update: whether the box renders collapsed.',
        },
        icon_text: { type: 'string', description: 'action=goal_group_add/goal_group_update: a single short glyph for the box, such as 📚.' },
        order: { type: 'integer', description: 'action=goal_group_add/update: position on the shelf; action=goal_update: position inside its box.' },
        goal_kind: {
          type: 'string',
          enum: GOAL_KINDS,
          description: 'action=goal_add/goal_update: legacy shorthand for tracking. "work" starts tracking at the default cadence, "practice" stops it. Prefer track_days / tracking.',
        },
        track_days: {
          type: 'integer',
          description: 'action=goal_add/goal_update: track this goal with a cadence of N days between touches (1-90). null or 0 stops tracking. This is what used to be "work".',
        },
        tracking: {
          type: ['object', 'boolean'],
          description: 'action=goal_add/goal_update: { every: N } to start or retune tracking, true for the default cadence, false to stop tracking. A goal without tracking is simply looked at on the calendar.',
        },
        touch: {
          type: 'boolean',
          description: 'action=goal_update: true records "this goal was pushed forward today" (goal_update touch: true). Use it only when the user says they moved it along, never because a block was merely scheduled.',
        },
        goal_done: {
          type: 'boolean',
          description: 'action=goal_add/goal_update: finish the goal (true) or reopen it (false). Applies to every goal: a finished goal stays on its page instead of disappearing.',
        },
        progress: {
          type: 'string',
          description: 'action=goal_add/goal_update: overwrite the goal\'s "where it stands now" snapshot (empty string clears it). Markdown is kept as typed.',
        },
        blockers: {
          type: 'string',
          description: 'action=goal_add/goal_update: overwrite the goal\'s "what is stuck now" snapshot (empty string clears it). Markdown is kept as typed.',
        },
        idea_id: {
          type: 'string',
          description: 'action=goal_idea_edit/goal_idea_delete: the idea to change or remove.',
        },
        done: {
          type: 'boolean',
          description: 'action=goal_idea/goal_idea_edit: whether the idea is used up (true) or back on the live shelf (false).',
        },
        entry_id: {
          type: 'string',
          description: 'action=goal_progress_edit/goal_progress_delete: the timeline entry to rewrite or remove.',
        },
        entry_kind: {
          type: 'string',
          enum: GOAL_ENTRY_KINDS,
          description: 'action=goal_progress/goal_progress_edit: progress (what moved), blocker (what is in the way), or note. Defaults to progress.',
        },
        set_blocker: {
          type: 'boolean',
          description: 'action=goal_progress: also overwrite the goal\'s blockers snapshot with this text (use when the entry is the current blocker).',
        },
        pool_id: { type: 'string', description: 'Target pool item for pool_take/pool_delete.' },
        routine_id: { type: 'string', description: 'Target fixed anchor for routine_delete.' },
        body_id: {
          type: 'string',
          description: 'action=body_done: the movement id being recorded. Defaults to today\'s item; other ids are rejected.',
        },
        level: {
          type: 'string',
          enum: ['normal', 'light'],
          description: 'action=body_done: "light" when the user did the shorter alternative.',
        },
        note_id: { type: 'string', description: 'action=note_delete/note_topic: the note to change or remove.' },
        text: { type: 'string', description: 'action=note_add, record_add/record_edit, goal_progress/goal_progress_edit/goal_idea/goal_idea_edit text, or action=body_goal long-term aim.' },
        note_kind: {
          type: 'string',
          enum: NOTE_KINDS,
          description: 'action=note_add: tip, memo, or harvest. Defaults to memo.',
        },
        topic_kind: {
          type: 'string',
          enum: ['goal', 'collection'],
          description: 'action=note_add/note_topic: file the note under a goal (a harvest about that work) or a free collection (a theme such as 人生哲理). Omit to use the inbox.',
        },
        topic_id: { type: 'string', description: 'action=note_add/note_topic: the goal or collection id from calendar_read.' },
        collection_id: { type: 'string', description: 'action=collection_delete: the collection to drop; its notes fall back to the inbox.' },
        date: { type: 'string', description: 'Day the block lands on, YYYY-MM-DD. For pool_take, omit period/slot to use that day\'s first free slot.' },
        period: { type: 'string', enum: PERIODS, description: 'morning, afternoon, or evening.' },
        slot: { type: 'integer', enum: SLOT_INDEXES, description: '0 or 1 inside the period.' },
        title: { type: 'string', description: 'Block, goal, or pool title.' },
        start: { type: 'string', description: 'Block start, HH:MM. Defaults to the slot window (see windows in calendar_read).' },
        end: { type: 'string', description: 'Block end, HH:MM, after start. Defaults to the slot window.' },
        kind: { type: 'string', enum: KINDS, description: 'deep, learn, review, relax, body, or admin. Relax is a legitimate block.' },
        note: { type: 'string', description: 'Optional note for edit or goal_update.' },
        learned: { type: 'string', description: 'action=complete: one line on what the user got from the block; it becomes a spaced review.' },
        color: { type: 'string', description: 'CSS color for a goal.' },
        archived: { type: 'boolean', description: 'action=goal_update: archive the goal when true.' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const request = { ...args }
      return store.mutate(document => execute(document, request, 'agent'))
    },
  }), 'dsh-calendar: calendar_write')
}
