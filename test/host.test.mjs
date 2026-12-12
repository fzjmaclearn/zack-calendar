import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'dscal-'))
process.env.DSH_CALENDAR_FILE = join(dir, 'calendar.json')

const { apply } = await import(new URL('../index.js', import.meta.url).href)

const tools = {}
const routes = {}
const ctx = {
  get() { return undefined },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  webServer: { register(route) { routes[route.path] = route; return () => {} } },
  tools: { register(tool) { tools[tool.name] = tool; return () => {} } },
  logger: { warn() {} },
}
apply(ctx)

const failures = []
function check(name, condition, detail) {
  if (condition) { console.log(`ok   ${name}`) } else { failures.push(name); console.log(`FAIL ${name}`, detail ?? '') }
}

function request(method, url, body) {
  const source = body === undefined ? [] : [Buffer.from(body, 'utf8')]
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() { for (const chunk of source) yield chunk },
  }
}

function response() {
  return {
    statusCode: 0,
    payload: null,
    setHeader() {},
    end(chunk) { if (chunk !== undefined) this.payload = JSON.parse(String(chunk)) },
  }
}

const route = routes['/api/dsh-calendar']
check('route registered', route !== undefined)

async function get(from, to) {
  const res = response()
  await route.handler(request('GET', `/api/dsh-calendar?from=${from}&to=${to}`), res)
  return res
}
async function post(payload) {
  const res = response()
  await route.handler(request('POST', '/api/dsh-calendar', JSON.stringify(payload)), res)
  return res
}

const today = new Date()
const pad = n => String(n).padStart(2, '0')
const day = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`

const first = await get(day, day)
check('GET state ok', first.payload?.ok === true, first.payload)
check('six free slots', first.payload?.state?.days?.[day]?.free?.length === 6, first.payload?.state?.days?.[day])
check('slot windows advertised', Array.isArray(first.payload?.state?.windows?.['morning:0'])
  && first.payload.state.windows['morning:0'][0] === '09:00', first.payload?.state?.windows)

const planned = await post({ action: 'plan', blocks: [{ date: day, period: 'morning', slot: 0, title: '写解析器' }] })
check('plan writes empty slot', planned.payload?.written?.length === 1, planned.payload)
check('plan block is ai source', planned.payload?.written?.[0]?.source === 'ai', planned.payload)
check('block carries its slot window', planned.payload?.written?.[0]?.start === '09:00'
  && planned.payload?.written?.[0]?.end === '10:30', planned.payload?.written?.[0])

const userAdd = await post({ action: 'add', date: day, period: 'evening', slot: 1, title: '陪家人散步', kind: 'relax' })
check('user add ok', userAdd.payload?.ok === true, userAdd.payload)
check('user block source user', userAdd.payload?.block?.source === 'user', userAdd.payload)
check('user block default window', userAdd.payload?.block?.start === '21:00'
  && userAdd.payload?.block?.end === '22:00', userAdd.payload?.block)

const customWindow = await post({ action: 'add', date: day, period: 'evening', slot: 0, title: '读一本书', start: '20:00', end: '20:40' })
check('explicit window kept', customWindow.payload?.block?.start === '20:00'
  && customWindow.payload?.block?.end === '20:40', customWindow.payload?.block)

const retimed = await post({ action: 'edit', block_id: customWindow.payload.block.id, start: '19:45', end: '20:30' })
check('edit retimes a block', retimed.payload?.block?.start === '19:45'
  && retimed.payload?.block?.end === '20:30', retimed.payload?.block)

const movedWindow = await post({ action: 'move', block_id: customWindow.payload.block.id, date: day, period: 'afternoon', slot: 0 })
check('moving to another slot adopts that window', movedWindow.payload?.block?.start === '14:00'
  && movedWindow.payload?.block?.end === '15:30', movedWindow.payload?.block)
await post({ action: 'delete', block_id: customWindow.payload.block.id })

const conflicted = await post({ action: 'plan', blocks: [{ date: day, period: 'evening', slot: 1, title: '写周报' }] })
check('plan reports conflict', conflicted.payload?.conflicts?.length === 1, conflicted.payload)
check('conflict keeps user title', conflicted.payload?.conflicts?.[0]?.existing?.title === '陪家人散步', conflicted.payload)

const afterConflict = await get(day, day)
const evening = afterConflict.payload?.state?.days?.[day]?.blocks?.find(b => b.period === 'evening' && b.slot === 1)
check('user block untouched', evening?.title === '陪家人散步', evening)

const refinable = await post({ action: 'plan', blocks: [{ date: day, period: 'morning', slot: 0, title: '写解析器（先看 RFC）' }] })
check('plan refines own draft', refinable.payload?.written?.[0]?.title === '写解析器（先看 RFC）', refinable.payload)

const beforeCount = ((await get(day, day)).payload?.state?.days?.[day]?.blocks ?? []).length
const partial = await post({
  action: 'plan',
  blocks: [
    { date: day, period: 'morning', slot: 1, title: '先写这块' },
    { date: 'not-a-day', period: 'morning', slot: 0, title: '坏块' },
  ],
})
check('invalid entry rejects the whole plan', partial.payload?.ok === false && partial.payload?.code === 'invalid_block', partial.payload)
const afterCount = ((await get(day, day)).payload?.state?.days?.[day]?.blocks ?? []).length
check('rejected plan wrote nothing', afterCount === beforeCount, { beforeCount, afterCount })

const state = await get(day, day)
const morning = state.payload?.state?.days?.[day]?.blocks?.find(b => b.period === 'morning' && b.slot === 0)

// The agent tools share the implementation; they must not touch user blocks.
const agentMove = await tools.calendar_write.execute({ action: 'move', block_id: evening.id, date: day, period: 'morning', slot: 1 })
check('agent cannot move user block', agentMove?.ok === false && agentMove?.code === 'conflict', agentMove)

const agentMoveOwn = await tools.calendar_write.execute({ action: 'move', block_id: morning.id, date: day, period: 'morning', slot: 1 })
check('agent moves its own draft', agentMoveOwn?.ok === true, agentMoveOwn)

const completed = await tools.calendar_write.execute({ action: 'complete', block_id: morning.id, learned: '闭包的捕获时机' })
check('complete schedules review', typeof completed?.review?.due === 'string', completed)
check('review due in two days', completed?.review?.due === shift(day, 2), completed?.review)

const read = await tools.calendar_read.execute({ from: day, to: day })
check('tool read returns rules', read?.rules?.slotsPerPeriod === 2, read?.rules?.slotsPerPeriod)
check('tool read hides done?', Array.isArray(read?.days?.[day]?.blocks), read?.days?.[day])

const reviewDone = await tools.calendar_write.execute({ action: 'review_done', review_id: completed.review.id })
check('review next stage due two days after its due date', reviewDone?.review?.due === shift(day, 4), reviewDone)
const reviewDone2 = await tools.calendar_write.execute({ action: 'review_done', review_id: completed.review.id })
check('third review due four days later', reviewDone2?.review?.due === shift(day, 8), reviewDone2)
const reviewDone3 = await tools.calendar_write.execute({ action: 'review_done', review_id: completed.review.id })
check('review finishes', reviewDone3?.finished === true, reviewDone3)

const goal = await tools.calendar_write.execute({ action: 'goal_add', title: '独立写完一个编译器' })
check('goal added', typeof goal?.goal?.id === 'string', goal)
const withGoal = await post({ action: 'plan', blocks: [{ date: day, period: 'afternoon', slot: 0, title: '读龙书第 3 章', goal_id: goal.goal.id }] })
check('goal attached to block', withGoal.payload?.written?.[0]?.goalId === goal.goal.id, withGoal.payload)

const cleared = await post({ action: 'edit', block_id: withGoal.payload.written[0].id, goal_id: null })
check('goal tag can be cleared', cleared.payload?.ok === true, cleared.payload)
const clearedState = await get(day, day)
check('goal cleared on the block', (clearedState.payload?.state?.days?.[day]?.blocks ?? []).find(b => b.id === withGoal.payload.written[0].id)?.goalId === null,
  (clearedState.payload?.state?.days?.[day]?.blocks ?? []).find(b => b.id === withGoal.payload.written[0].id))

// The goals page schedules a goal by adding one block that is already tagged,
// so the goal never has to be attached after the fact.
const goalPlaced = await post({
  action: 'add', date: shift(day, 1), period: 'morning', slot: 0,
  title: '读龙书第 4 章', goal_id: goal.goal.id,
})
check('a block can be added already tagged with a goal',
  goalPlaced.payload?.ok === true && goalPlaced.payload?.block?.goalId === goal.goal.id
  && goalPlaced.payload?.block?.source === 'user', goalPlaced.payload)

const pool = await post({ action: 'pool_add', title: '整理笔记模板' })
check('pool add', pool.payload?.ok === true, pool.payload)
const taken = await post({ action: 'pool_take', id: pool.payload.poolItem.id, date: day, period: 'evening', slot: 0 })
check('pool take writes block', taken.payload?.ok === true, taken.payload)

// A backlog item has no date of its own: it waits until the user schedules it,
// and a future date without a slot gets that day's first free block.
const later = shift(day, 9)
const backlog = await post({ action: 'pool_add', title: '整理索引文件' })
const scheduled = await post({ action: 'pool_take', id: backlog.payload.poolItem.id, date: later })
check('backlog can be scheduled to a future day without a slot',
  scheduled.payload?.ok === true && scheduled.payload?.date === later
  && scheduled.payload?.block?.period === 'morning' && scheduled.payload?.block?.slot === 0, scheduled.payload)

const full = shift(day, 21)
for (const period of ['morning', 'afternoon', 'evening']) {
  for (const slot of [0, 1]) {
    await post({ action: 'add', date: full, period, slot, title: `占位 ${period}${slot}` })
  }
}
const noRoomItem = await post({ action: 'pool_add', title: '排不进去的事' })
const noRoom = await post({ action: 'pool_take', id: noRoomItem.payload.poolItem.id, date: full })
check('a full day is reported instead of silently dropping the item',
  noRoom.payload?.ok === false && noRoom.payload?.code === 'day_full', noRoom.payload)
const stillPooled = await get(full, full)
check('the rejected item stays in the backlog', stillPooled.payload?.state?.pool?.some(item => item.id === noRoomItem.payload.poolItem.id),
  stillPooled.payload?.state?.pool)

// Goals no longer advance in rounds. What separates a project from a habit is
// whether it is TRACKED — the one property that answers "am I still pushing this
// forward", which is the question rounds were standing in for.
const tracked = await tools.calendar_write.execute({ action: 'goal_add', title: '把解析器做完', track_days: 7 })
check('a goal can be created already tracked',
  tracked?.goal?.kind === 'work' && tracked?.goal?.tracking?.every === 7, tracked)
const trackedId = tracked.goal.id
// A goal you just switched tracking on counts as touched today: the clock has
// to start somewhere, or a fresh project would read as "never touched" forever.
check('a new tracked goal starts its clock today',
  tracked?.goal?.tracking?.lastTouch === day && tracked?.goal?.tracking?.daysSince === 0,
  tracked?.goal?.tracking)
check('an untouched goal is not overdue', tracked?.goal?.tracking?.overdue === false, tracked?.goal?.tracking)

// "记一次推进" is a fact the user reports, not something the panel infers.
const touched = await tools.calendar_write.execute({ action: 'goal_update', goal_id: trackedId, touch: true })
check('a touch stamps today', touched?.goal?.tracking?.lastTouch === day, touched?.goal?.tracking)
check('a fresh touch is due in one cadence',
  touched?.goal?.tracking?.due === shift(day, 7) && touched?.goal?.tracking?.daysSince === 0, touched?.goal?.tracking)
check('a fresh touch is not overdue', touched?.goal?.tracking?.overdue === false, touched?.goal?.tracking)

// The cadence can be retuned without losing the last touch.
const retuned = await tools.calendar_write.execute({ action: 'goal_update', goal_id: trackedId, track_days: 3 })
check('retuning the cadence keeps the last touch',
  retuned?.goal?.tracking?.every === 3 && retuned?.goal?.tracking?.lastTouch === day, retuned?.goal?.tracking)
check('retuning moves the due date', retuned?.goal?.tracking?.due === shift(day, 3), retuned?.goal?.tracking)

// Tracking is a choice, and turning it off must not throw the history away.
const stopped = await tools.calendar_write.execute({ action: 'goal_update', goal_id: trackedId, tracking: false })
check('tracking can be turned off', stopped?.goal?.tracking === null, stopped?.goal)
check('an untracked goal reads as practice', stopped?.goal?.kind === 'practice', stopped?.goal)
const restarted = await tools.calendar_write.execute({ action: 'goal_update', goal_id: trackedId, tracking: true })
check('tracking can be turned back on at the default cadence',
  restarted?.goal?.tracking?.every === 7, restarted?.goal?.tracking)

// A bad cadence is refused rather than silently clamped into something absurd.
const silly = await tools.calendar_write.execute({ action: 'goal_add', title: '乱来', track_days: 4000 })
check('an out-of-range cadence is ignored, not clamped',
  silly?.goal?.tracking === null, silly?.goal?.tracking)

// Closing is not tied to tracking: anything the user stopped doing can say so.
const anyDone = await tools.calendar_write.execute({ action: 'goal_update', goal_id: goal.goal.id, goal_done: true })
check('an untracked goal can be closed', anyDone?.ok === true && anyDone?.goal?.done === true, anyDone)
const anyReopen = await tools.calendar_write.execute({ action: 'goal_update', goal_id: goal.goal.id, goal_done: false })
check('a closed goal can be reopened', anyReopen?.ok === true && anyReopen?.goal?.done === false, anyReopen)

const defaultKind = await tools.calendar_write.execute({ action: 'goal_add', title: '练钢琴' })
check('a goal defaults to untracked',
  defaultKind?.goal?.kind === 'practice' && defaultKind?.goal?.tracking === null, defaultKind)
const badKind = await tools.calendar_write.execute({ action: 'goal_add', title: '乱来', goal_kind: 'hobby' })
check('unknown goal kind rejected', badKind?.ok === false && badKind?.code === 'invalid_goal_kind', badKind)
// The legacy word still means what it meant: "this is the one I push forward".
const legacyWork = await tools.calendar_write.execute({ action: 'goal_add', title: '整理仓库', goal_kind: 'work' })
check('legacy goal_kind "work" starts tracking',
  legacyWork?.goal?.tracking?.every === 7 && legacyWork?.goal?.kind === 'work', legacyWork?.goal)
const legacyPractice = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: legacyWork.goal.id, goal_kind: 'practice',
})
check('legacy goal_kind "practice" stops tracking',
  legacyPractice?.goal?.tracking === null && legacyPractice?.goal?.kind === 'practice', legacyPractice?.goal)

// Ticking a block IS a touch (it is evidence the project moved), but scheduling
// one is not: the plan working must not look like progress. The goal is backdated
// so "today" and "the last touch" cannot be confused.
const freshTracked = await tools.calendar_write.execute({ action: 'goal_add', title: '重写课程大纲', track_days: 5 })
const freshId = freshTracked.goal.id
const backdated = JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8'))
backdated.goals.find(goal => goal.id === freshId).tracking.since = shift(day, -9)
await writeFile(process.env.DSH_CALENDAR_FILE, JSON.stringify(backdated))
const workBlock = await post({
  action: 'plan', blocks: [{ date: day, period: 'morning', slot: 0, title: '重构解析器', goal_id: freshId }],
})
const beforeTick = await get(day, day)
check('a stale goal reads as overdue',
  (beforeTick.payload?.state?.goals ?? []).find(g => g.id === freshId)?.tracking?.overdue === true,
(beforeTick.payload?.state?.goals ?? []).find(g => g.id === freshId)?.tracking)
check('a scheduled block is not a touch',
  (beforeTick.payload?.state?.goals ?? []).find(g => g.id === freshId)?.tracking?.lastTouch === shift(day, -9),
(beforeTick.payload?.state?.goals ?? []).find(g => g.id === freshId)?.tracking)
await post({ action: 'complete', block_id: workBlock.payload.written[0].id })
const afterWorkBlock = await get(day, day)
check('ticking a tagged block counts as a touch',
  (afterWorkBlock.payload?.state?.goals ?? []).find(g => g.id === freshId)?.tracking?.lastTouch === day,
  (afterWorkBlock.payload?.state?.goals ?? []).find(g => g.id === freshId)?.tracking)
const workState = await get(day, day)
check('state carries the tracking block',
  (workState.payload?.state?.goals ?? []).some(g => g.id === freshId
    && g.kind === 'work' && g.tracking?.every === 5 && g.tracking?.lastTouch === day),
  workState.payload?.state?.goals)
check('read documents the tracking rules',
  typeof workState.payload?.state?.goals === 'object'
  && typeof (await tools.calendar_read.execute({ from: day, to: day }))?.rules?.goalTracking === 'string',
  (await tools.calendar_read.execute({ from: day, to: day }))?.rules?.goalTracking?.slice(0, 40))

const bad = await post({ action: 'nope' })
check('unknown action rejected', bad.payload?.ok === false && bad.payload?.code === 'unknown_action', bad.payload)
check('unknown action uses 409', bad.statusCode === 409, bad.statusCode)

// Fixed anchors (routines): materialize into free slots from today, respect a skip,
// and stay out of the agent's reach exactly like a user block.
const routine = await tools.calendar_write.execute({
  action: 'routine_add', title: '每天 30 分钟复盘', period: 'afternoon', slot: 1, kind: 'review',
})
check('routine added', typeof routine?.routine?.id === 'string', routine)

const tomorrow = shift(day, 1)
const withRoutine = await post({ action: 'noop' })
const routineState = await get(day, tomorrow)
const todayBlocks = routineState.payload?.state?.days?.[day]?.blocks ?? []
const tomorrowBlocks = routineState.payload?.state?.days?.[tomorrow]?.blocks ?? []
check('routine materialized today', todayBlocks.some(b => b.source === 'routine' && b.title === '每天 30 分钟复盘'), todayBlocks)
check('routine materialized tomorrow', tomorrowBlocks.some(b => b.source === 'routine'), tomorrowBlocks)
check('routine listed in state', (routineState.payload?.state?.routines ?? []).length === 1, routineState.payload?.state?.routines)

const routineBlock = tomorrowBlocks.find(b => b.source === 'routine')
const blockedPlan = await tools.calendar_write.execute({
  action: 'plan', blocks: [{ date: tomorrow, period: 'afternoon', slot: 1, title: '写周报' }],
})
check('agent cannot plan over a fixed anchor', blockedPlan?.conflicts?.length === 1, blockedPlan)

const skipped = await post({ action: 'delete', block_id: routineBlock.id })
check('user delete skips the anchor for that day', skipped.payload?.ok === true, skipped.payload)
const afterSkip = await get(tomorrow, tomorrow)
const stillThere = (afterSkip.payload?.state?.days?.[tomorrow]?.blocks ?? []).some(b => b.source === 'routine')
check('skipped anchor does not come back', stillThere === false, afterSkip.payload?.state?.days?.[tomorrow])

const agentRoutineDelete = await tools.calendar_write.execute({ action: 'delete', block_id: (todayBlocks.find(b => b.source === 'routine') ?? {}).id })
check('agent cannot delete a fixed anchor', agentRoutineDelete?.ok === false && agentRoutineDelete?.code === 'conflict', agentRoutineDelete)

const removed = await tools.calendar_write.execute({ action: 'routine_delete', routine_id: routine.routine.id })
check('routine removed', removed?.ok === true, removed)

// Movement is a weekly prescription from the public-health guidelines. It does
// not depend on what is planned in the calendar, and a session counts only when
// the user records it.
const bodyState = await get(day, day)
const movement = bodyState.payload?.state?.body
check('state carries today\'s movement', typeof movement?.item?.title === 'string', movement)
check('movement names its program week', movement?.week >= 1 && typeof movement?.deload === 'boolean', movement?.week)
check('movement carries weekly targets',
  movement?.stats?.aerobic?.target === 150 && movement?.stats?.strength?.target === 2, movement?.stats)
check('movement tracks high-intensity sessions', movement?.stats?.vigorous?.target === 2, movement?.stats?.vigorous)
check('movement looks at the last three days', Array.isArray(movement?.recent) && movement.recent.length === 3,
  movement?.recent)
check('movement previews the next three days', Array.isArray(movement?.next) && movement.next.length === 3,
  movement?.next)
check('movement explains why', typeof movement?.why === 'string' && movement.why.length > 0, movement?.why)
check('movement is not derived from blocks',
  (await get(shift(day, 30), shift(day, 30))).payload?.state?.body?.item?.id !== undefined, 'far day still has a plan')

// The week mixes resistance and short HIIT so it works indoors, not just outdoors.
// `state.body` always describes today, so the weekly plan — not a future day's
// body — is what names the other days' templates.
const weekdayOfDay = value => {
  const [year, month, date] = value.split('-').map(Number)
  return new Date(year, month - 1, date).getDay()
}
const tuesdayPlan = (movement?.weekPlan ?? []).find(item => weekdayOfDay(item.day) === 2)
check('the week contains a HIIT Tuesday',
  tuesdayPlan?.kind === 'vigorous' && (tuesdayPlan?.steps ?? []).length === 4, tuesdayPlan)
check('the HIIT day happens indoors', tuesdayPlan?.place === '室内', tuesdayPlan)
check('the day names its equipment', typeof movement?.item?.equipment === 'string', movement?.item)
// Today's prescription carries an outdoor variant only on some weekdays
// (null on indoor-only days); assert the field is well-formed either way.
check('today exposes a well-formed outdoor slot',
  movement?.item?.outdoor === null || typeof movement?.item?.outdoor?.title === 'string', movement?.item?.outdoor)
const weekPlanItems = movement?.weekPlan ?? []
check('the week has two resistance days',
  weekPlanItems.filter(item => item.title.includes('力量')).length === 2, weekPlanItems.map(item => item.title))
check('the week has two high-intensity days',
  weekPlanItems.filter(item => item.title.includes('HIIT') || item.title.includes('间歇')).length === 2,
  weekPlanItems.map(item => item.title))
check('week plan names where each day happens',
  weekPlanItems.length === 7 && weekPlanItems.every(item => typeof item.place === 'string'), weekPlanItems)

// Every day must be actionable without looking anything up: named movements with
// a dose and one form cue, plus warm-up and cool-down.
const planWeek = movement?.weekPlan ?? []
check('every movement day lists concrete steps',
  planWeek.every(item => (item.steps ?? []).length >= 3), planWeek.map(item => item.steps?.length))
check('every step carries a dose and a form cue',
  planWeek.every(item => (item.steps ?? []).every(step => step.name && step.dose && step.cue)),
  planWeek.map(item => item.steps))
check('every movement day has a warm-up',
  planWeek.every(item => typeof item.warmup === 'string' && item.warmup.length > 0), planWeek.map(item => item.warmup))
const hiitItem = planWeek.find(item => item.kind === 'vigorous')
check('the HIIT day names four movements and its work/rest scheme',
  hiitItem?.steps?.length === 4 && hiitItem?.circuit?.work === '30 秒' && hiitItem?.circuit?.rounds === 2,
  hiitItem)
const strengthItem = planWeek.find(item => item.kind === 'strength')
check('a resistance day prescribes sets and reps',
  (strengthItem?.steps ?? []).filter(step => step.dose.includes('组')).length >= 3, strengthItem?.steps)

const statsBefore = JSON.stringify(movement.stats)
const recorded = await post({ action: 'body_done', date: day })
check('recording movement marks it done', recorded.payload?.body?.done === true, recorded.payload?.body)
const statsAfter = JSON.stringify(recorded.payload?.body?.stats)
check('recording movement moves a weekly total', statsAfter !== statsBefore, { statsBefore, statsAfter })

const unrecorded = await post({ action: 'body_done', date: day, done: false })
check('movement can be un-recorded', unrecorded.payload?.body?.done === false, unrecorded.payload?.body)
const light = await post({ action: 'body_done', date: day, level: 'light' })
check('a lighter session records its level', light.payload?.body?.level === 'light', light.payload?.body)
const wrongBody = await post({ action: 'body_done', body_id: 'not-today' })
check('a movement id that is not today\'s is rejected',
  wrongBody.payload?.ok === false && wrongBody.payload?.code === 'invalid_body_id', wrongBody.payload)

const aim = await tools.calendar_write.execute({ action: 'body_goal', text: '能连续跑 5 公里' })
check('long-term movement aim saved', aim?.goal === '能连续跑 5 公里', aim)
const aimState = await get(day, day)
check('aim surfaces with the prescription', aimState.payload?.state?.body?.goal === '能连续跑 5 公里',
  aimState.payload?.state?.body?.goal)

// Notes are the capture layer: quick, newest first, and removable.
const note = await post({ action: 'note_add', text: 'RFC 2616 的缓存过期规则比想象中绕', kind: 'tip' })
check('note added', typeof note.payload?.note?.id === 'string', note.payload)
const notesState = await get(day, day)
check('note is in state', notesState.payload?.state?.notes?.[0]?.text === 'RFC 2616 的缓存过期规则比想象中绕',
  notesState.payload?.state?.notes)
check('note keeps its kind', notesState.payload?.state?.notes?.[0]?.kind === 'tip', notesState.payload?.state?.notes)
const noteRemoved = await post({ action: 'note_delete', note_id: note.payload.note.id })
check('note deleted', noteRemoved.payload?.ok === true, noteRemoved.payload)
const emptyNote = await post({ action: 'note_add', text: '   ' })
check('empty note rejected', emptyNote.payload?.ok === false && emptyNote.payload?.code === 'invalid_note', emptyNote.payload)

// A note starts in the inbox and can be filed later: under a goal (a harvest
// about that work) or under a free collection that is not a goal at all.
const filed = await post({ action: 'note_add', text: '练琴时先慢速分手，再合手' })
check('note starts in the inbox', filed.payload?.note?.topic === null, filed.payload?.note)
const toGoal = await post({ action: 'note_topic', note_id: filed.payload.note.id, topic_kind: 'goal', topic_id: goal.goal.id })
check('note can be filed under a goal', toGoal.payload?.note?.topic?.kind === 'goal', toGoal.payload?.note)
const filedState = await get(day, day)
const filedNote = (filedState.payload?.state?.notes ?? []).find(item => item.id === filed.payload.note.id)
check('filing resolves the goal title', filedNote?.topicTitle === '独立写完一个编译器', filedNote)

const collection = await post({ action: 'collection_add', title: '人生哲理' })
check('collection added', typeof collection.payload?.collection?.id === 'string', collection.payload)
const again = await post({ action: 'collection_add', title: '人生哲理' })
check('duplicate collection reuses the same one', again.payload?.collection?.id === collection.payload.collection.id, again.payload)

const toCollection = await post({
  action: 'note_topic', note_id: filed.payload.note.id, topic_kind: 'collection', topic_id: collection.payload.collection.id,
})
check('note can be filed under a collection', toCollection.payload?.note?.topic?.kind === 'collection', toCollection.payload?.note)
const inboxBack = await post({ action: 'note_topic', note_id: filed.payload.note.id })
check('note can go back to the inbox', inboxBack.payload?.note?.topic === null, inboxBack.payload?.note)
const badTopic = await post({ action: 'note_topic', note_id: filed.payload.note.id, topic_kind: 'galaxy', topic_id: 'x' })
check('a malformed topic is rejected', badTopic.payload?.ok === false && badTopic.payload?.code === 'invalid_topic', badTopic.payload)
const goneTopic = await post({ action: 'note_topic', note_id: filed.payload.note.id, topic_kind: 'goal', topic_id: 'nope' })
check('a missing topic is rejected', goneTopic.payload?.ok === false && goneTopic.payload?.code === 'not_found', goneTopic.payload)

await post({ action: 'note_topic', note_id: filed.payload.note.id, topic_kind: 'collection', topic_id: collection.payload.collection.id })
const dropped = await post({ action: 'collection_delete', collection_id: collection.payload.collection.id })
check('collection deleted', dropped.payload?.ok === true, dropped.payload)
const afterDrop = await get(day, day)
check('notes survive a dropped collection',
  (afterDrop.payload?.state?.notes ?? []).find(item => item.id === filed.payload.note.id)?.topic === null,
  afterDrop.payload?.state?.notes)
check('state reports how many notes exist in total',
  typeof afterDrop.payload?.state?.notesTotal === 'number' && afterDrop.payload.state.notesTotal >= 1,
  afterDrop.payload?.state?.notesTotal)

// A block keeps its own log: entries written while that block is being done,
// each stamped with the moment it was written and readable from the block.
const loggedBlock = userAdd.payload.block.id
const firstRecord = await post({ action: 'record_add', block_id: loggedBlock, text: '走到河边，风很大' })
check('record added to a block', firstRecord.payload?.ok === true
  && firstRecord.payload?.record?.text === '走到河边，风很大', firstRecord.payload)
check('record carries the moment it was written', typeof firstRecord.payload?.record?.at === 'string',
  firstRecord.payload?.record)
const secondRecord = await post({ action: 'record_add', block_id: loggedBlock, text: '回程买了两斤橘子' })
check('a second record is added', secondRecord.payload?.ok === true, secondRecord.payload)
const loggedState = await get(day, day)
const logged = (loggedState.payload?.state?.days?.[day]?.blocks ?? []).find(block => block.id === loggedBlock)
check('the block carries its records in order',
  (logged?.records ?? []).map(record => record.text).join('|') === '走到河边，风很大|回程买了两斤橘子', logged?.records)
check('records are written by the user', (logged?.records ?? []).every(record => record.source === 'user'), logged?.records)
const emptyRecord = await post({ action: 'record_add', block_id: loggedBlock, text: '   ' })
check('an empty record is rejected',
  emptyRecord.payload?.ok === false && emptyRecord.payload?.code === 'invalid_text', emptyRecord.payload)
const orphanRecord = await post({ action: 'record_add', block_id: 'nope', text: 'x' })
check('a record needs a real block',
  orphanRecord.payload?.ok === false && orphanRecord.payload?.code === 'not_found', orphanRecord.payload)
const removedRecord = await post({ action: 'record_delete', block_id: loggedBlock, record_id: firstRecord.payload.record.id })
check('a record can be deleted', removedRecord.payload?.ok === true, removedRecord.payload)
const restoredRecord = await post({
  action: 'record_add', block_id: loggedBlock, text: '走到河边，风很大', at: firstRecord.payload.record.at,
})
check('an undo restores the record at its original time',
  restoredRecord.payload?.record?.at === firstRecord.payload.record.at, restoredRecord.payload?.record)
const restoredState = await get(day, day)
const restoredBlock = (restoredState.payload?.state?.days?.[day]?.blocks ?? []).find(block => block.id === loggedBlock)
check('a restored record returns to its place in the log',
  restoredBlock?.records?.[0]?.id === restoredRecord.payload.record.id, restoredBlock?.records)

// A record's words can be corrected in place; its timestamp and order stay put.
const originalAt = firstRecord.payload.record.at
const editedRecord = await post({
  action: 'record_edit', block_id: loggedBlock, record_id: restoredRecord.payload.record.id,
  text: '走到河边，风很大，后来放晴了',
})
check('a record can be edited', editedRecord.payload?.ok === true
  && editedRecord.payload?.record?.text === '走到河边，风很大，后来放晴了', editedRecord.payload)
check('editing keeps the original timestamp', editedRecord.payload?.record?.at === originalAt, editedRecord.payload?.record)
check('editing returns the previous text for undo',
  editedRecord.payload?.previous?.text === '走到河边，风很大', editedRecord.payload?.previous)
const editedState = await get(day, day)
const editedBlock = (editedState.payload?.state?.days?.[day]?.blocks ?? []).find(block => block.id === loggedBlock)
check('the edited record stays first in the log',
  editedBlock?.records?.[0]?.id === restoredRecord.payload.record.id, editedBlock?.records)
const undoneEdit = await post({
  action: 'record_edit', block_id: loggedBlock, record_id: restoredRecord.payload.record.id,
  text: editedRecord.payload.previous.text,
})
check('an edit can be undone by writing the previous text back',
  undoneEdit.payload?.record?.text === '走到河边，风很大', undoneEdit.payload)
const emptyEdit = await post({
  action: 'record_edit', block_id: loggedBlock, record_id: restoredRecord.payload.record.id, text: '  ',
})
check('an empty edit is rejected',
  emptyEdit.payload?.ok === false && emptyEdit.payload?.code === 'invalid_text', emptyEdit.payload)
const orphanEdit = await post({ action: 'record_edit', block_id: loggedBlock, record_id: 'nope', text: 'x' })
check('editing a missing record is rejected',
  orphanEdit.payload?.ok === false && orphanEdit.payload?.code === 'not_found', orphanEdit.payload)

// The agent may add to the log when asked, but a record it did not write is
// still the user's: it is reported, not deleted.
const agentRecord = await tools.calendar_write.execute({
  action: 'record_add', block_id: loggedBlock, text: '（AI 记的）明天带伞',
})
check('agent can add a record', agentRecord?.ok === true && agentRecord.record.source === 'ai', agentRecord)
const agentDeletesUserRecord = await tools.calendar_write.execute({
  action: 'record_delete', block_id: loggedBlock, record_id: secondRecord.payload.record.id,
})
check('agent cannot delete the user\'s record',
  agentDeletesUserRecord?.ok === false && agentDeletesUserRecord?.code === 'conflict', agentDeletesUserRecord)
const agentDeletesOwnRecord = await tools.calendar_write.execute({
  action: 'record_delete', block_id: loggedBlock, record_id: agentRecord.record.id,
})
check('agent removes its own record', agentDeletesOwnRecord?.ok === true, agentDeletesOwnRecord)
const agentRecord2 = await tools.calendar_write.execute({
  action: 'record_add', block_id: loggedBlock, text: '（AI 记的）带伞',
})
const agentEditsUserRecord = await tools.calendar_write.execute({
  action: 'record_edit', block_id: loggedBlock,
  record_id: secondRecord.payload.record.id, text: '改掉用户的记录',
})
check('agent cannot edit the user\'s record',
  agentEditsUserRecord?.ok === false && agentEditsUserRecord?.code === 'conflict', agentEditsUserRecord)
const agentEditsOwnRecord = await tools.calendar_write.execute({
  action: 'record_edit', block_id: loggedBlock,
  record_id: agentRecord2.record.id, text: '（AI 改的）带伞和水',
})
check('agent can edit its own record',
  agentEditsOwnRecord?.ok === true && agentEditsOwnRecord.record.text === '（AI 改的）带伞和水', agentEditsOwnRecord)

// A hand-edited document must not break the panel: junk entries are dropped and
// a record without an id still gets one.
const documentFile = process.env.DSH_CALENDAR_FILE
const handEdited = JSON.parse(await readFile(documentFile, 'utf8'))
handEdited.days[day].blocks.find(block => block.id === loggedBlock).records = [
  { text: '手改的一条' }, { text: '   ' }, 'junk',
]
await writeFile(documentFile, JSON.stringify(handEdited))
const healed = await get(day, day)
const healedBlock = (healed.payload?.state?.days?.[day]?.blocks ?? []).find(block => block.id === loggedBlock)
check('hand-edited records are normalized',
  (healedBlock?.records ?? []).length === 1 && healedBlock.records[0].text === '手改的一条'
  && typeof healedBlock.records[0].id === 'string' && typeof healedBlock.records[0].at === 'string',
  healedBlock?.records)

const readBody = await tools.calendar_read.execute({ from: day, to: day })
check('read tool returns the movement plan', typeof readBody?.body?.item?.id === 'string', readBody?.body?.item)
check('read tool returns notes', Array.isArray(readBody?.notes), readBody?.notes)

// A goal keeps a progress page: two overwritable snapshots answering "where it
// stands" and "what is stuck" right now, plus a dated timeline of what moved.
const progressGoal = await tools.calendar_write.execute({
  action: 'goal_add', title: '把日程插件做出目标抽屉', goal_kind: 'work',
})
const progressId = progressGoal.goal.id
check('a new goal starts with empty snapshots',
  progressGoal?.goal?.progress === '' && progressGoal?.goal?.blockers === ''
  && progressGoal?.goal?.progressUpdatedAt === null && progressGoal?.goal?.progressLog?.length === 0, progressGoal)

const snap = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: progressId, progress: 'Host 侧读写完成，Client 抽屉还没做',
})
check('progress snapshot is written', snap?.goal?.progress === 'Host 侧读写完成，Client 抽屉还没做', snap?.goal?.progress)
check('writing the snapshot stamps when it was refreshed',
  typeof snap?.goal?.progressUpdatedAt === 'string' && !Number.isNaN(Date.parse(snap.goal.progressUpdatedAt)),
  snap?.goal?.progressUpdatedAt)
const blocked = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: progressId, blockers: '抽屉的宽度在折叠侧栏里会挤',
})
check('blockers snapshot is written separately',
  blocked?.goal?.progress === 'Host 侧读写完成，Client 抽屉还没做'
  && blocked?.goal?.blockers === '抽屉的宽度在折叠侧栏里会挤', blocked?.goal)

const refreshed = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: progressId, progress: 'Host 和 Client 都通了，差文档',
})
check('a snapshot is overwritten, not appended',
  refreshed?.goal?.progress === 'Host 和 Client 都通了，差文档' && refreshed?.goal?.progressLog?.length === 0,
  refreshed?.goal)

const entryOne = await tools.calendar_write.execute({
  action: 'goal_progress', goal_id: progressId, text: '抽屉骨架画完了',
})
check('a progress entry is appended', entryOne?.entry?.text === '抽屉骨架画完了'
  && entryOne?.entry?.kind === 'progress' && entryOne?.entry?.source === 'ai', entryOne?.entry)
check('an appended entry shows up on the goal', entryOne?.goal?.progressLog?.length === 1, entryOne?.goal?.progressLog)
check('the newest entry rides along for the card',
  entryOne?.goal?.lastProgress?.text === '抽屉骨架画完了', entryOne?.goal?.lastProgress)
const entryTwo = await tools.calendar_write.execute({
  action: 'goal_progress', goal_id: progressId, text: '侧栏宽度按 36px 起算', entry_kind: 'note',
})
check('an entry can be a note', entryTwo?.entry?.kind === 'note', entryTwo?.entry)
const blockerEntry = await tools.calendar_write.execute({
  action: 'goal_progress', goal_id: progressId, text: '热力图和数据挤在一张卡里', entry_kind: 'blocker', set_blocker: true,
})
check('a blocker entry can refresh the blockers snapshot',
  blockerEntry?.goal?.blockers === '热力图和数据挤在一张卡里', blockerEntry?.goal?.blockers)
check('entries keep their order', (blockerEntry?.goal?.progressLog ?? []).map(entry => entry.text).join('|')
  === '抽屉骨架画完了|侧栏宽度按 36px 起算|热力图和数据挤在一张卡里', blockerEntry?.goal?.progressLog)

const badEntryKind = await tools.calendar_write.execute({
  action: 'goal_progress', goal_id: progressId, text: 'x', entry_kind: 'diary',
})
check('an unknown entry kind is rejected',
  badEntryKind?.ok === false && badEntryKind?.code === 'invalid_entry_kind', badEntryKind)
const emptyEntry = await tools.calendar_write.execute({ action: 'goal_progress', goal_id: progressId, text: '  ' })
check('an empty entry is rejected',
  emptyEntry?.ok === false && emptyEntry?.code === 'invalid_text', emptyEntry)
const orphanEntry = await tools.calendar_write.execute({ action: 'goal_progress', goal_id: 'nope', text: 'x' })
check('a progress entry needs a real goal',
  orphanEntry?.ok === false && orphanEntry?.code === 'not_found', orphanEntry)

// Full access: the agent may rewrite or remove even an entry the user wrote —
// this is the one place where the user asked for that, and it is documented.
const entryId = entryTwo.entry.id
const rewritten = await tools.calendar_write.execute({
  action: 'goal_progress_edit', goal_id: progressId, entry_id: entryId, text: '侧栏宽度按 36px 起算，折叠态也要看',
})
check('an entry can be rewritten', rewritten?.entry?.text === '侧栏宽度按 36px 起算，折叠态也要看', rewritten?.entry)
check('editing keeps the original timestamp', rewritten?.entry?.at === entryTwo.entry.at, rewritten?.entry)
check('editing returns the previous text for undo',
  rewritten?.previous?.text === '侧栏宽度按 36px 起算', rewritten?.previous)
const removedEntry = await tools.calendar_write.execute({
  action: 'goal_progress_delete', goal_id: progressId, entry_id: entryTwo.entry.id,
})
check('an entry can be removed', removedEntry?.ok === true
  && (removedEntry?.goal?.progressLog ?? []).every(entry => entry.id !== entryTwo.entry.id), removedEntry?.goal)
const restoredEntry = await post({
  action: 'goal_progress', goal_id: progressId, text: '侧栏宽度按 36px 起算', at: entryTwo.entry.at,
})
check('an undo restores the entry at its original time', restoredEntry.payload?.entry?.at === entryTwo.entry.at,
  restoredEntry.payload?.entry)
const restoreOrder = await get(day, day)
const restoredGoal = (restoreOrder.payload?.state?.goals ?? []).find(item => item.id === progressId)
check('a restored entry returns to its place in the timeline',
  (restoredGoal?.progressLog ?? []).map(entry => entry.text).join('|') === '抽屉骨架画完了|侧栏宽度按 36px 起算|热力图和数据挤在一张卡里',
  restoredGoal?.progressLog)

// The progress page travels with the goal through calendar_read, so a fresh
// session can advise on it without asking the user to repeat themselves.
const progressRead = await tools.calendar_read.execute({ from: day, to: day })
const readGoal = (progressRead?.goals ?? []).find(item => item.id === progressId)
check('read carries the snapshots', readGoal?.progress === 'Host 和 Client 都通了，差文档'
  && readGoal?.blockers === '热力图和数据挤在一张卡里', readGoal)
check('read carries the timeline', (readGoal?.progressLog ?? []).length === 3, readGoal?.progressLog)
check('read documents the progress rules',
  typeof progressRead?.rules?.goalProgress === 'string' && progressRead.rules.goalProgress.includes('goal_progress'),
  progressRead?.rules?.goalProgress)

// A snapshot can be cleared the same way any other field can.
const clearedBlocker = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: progressId, blockers: '',
})
check('a snapshot can be cleared', clearedBlocker?.goal?.blockers === '', clearedBlocker?.goal?.blockers)
check('clearing the snapshot keeps the timeline', (clearedBlocker?.goal?.progressLog ?? []).length === 3,
  clearedBlocker?.goal?.progressLog)

// A goal can be created with its starting state already written.
const bornWithProgress = await tools.calendar_write.execute({
  action: 'goal_add', title: '跑一次半马', goal_kind: 'practice', progress: '能连跑 8 公里', blockers: '膝盖外侧有点紧',
})
check('a goal can start with its progress written',
  bornWithProgress?.goal?.progress === '能连跑 8 公里' && bornWithProgress?.goal?.blockers === '膝盖外侧有点紧'
  && typeof bornWithProgress?.goal?.progressUpdatedAt === 'string', bornWithProgress?.goal)

// Ideas are a third surface: many per goal, ordered by hand, each independently
// "used up". They must not be confused with the timeline or the snapshots.
const ideaOne = await tools.calendar_write.execute({
  action: 'goal_idea', goal_id: progressId, text: '把抽屉做成左右两栏：左边现状，右边点子',
})
check('an idea is added to its own shelf', ideaOne?.idea?.text === '把抽屉做成左右两栏：左边现状，右边点子'
  && ideaOne?.idea?.done === false && ideaOne?.idea?.source === 'ai', ideaOne?.idea)
check('an idea does not become a timeline entry',
  (ideaOne?.goal?.progressLog ?? []).length === 3, ideaOne?.goal?.progressLog)
const ideaTwo = await tools.calendar_write.execute({
  action: 'goal_idea', goal_id: progressId,
  text: '## 点子：合并式输入\n\n- 一段话里写 **几件事**\n- 保存时按行拆开',
})
check('a new idea lands on top', (ideaTwo?.goal?.ideas ?? []).map(idea => idea.text).slice(0, 1)[0]
  === '## 点子：合并式输入\n\n- 一段话里写 **几件事**\n- 保存时按行拆开', ideaTwo?.goal?.ideas)
check('an idea keeps markdown verbatim',
  (ideaTwo?.goal?.ideas ?? [])[0]?.text?.includes('**几件事**') && (ideaTwo?.goal?.ideas ?? [])[0]?.text?.includes('\n\n'),
  ideaTwo?.goal?.ideas?.[0])
const openIdeas = await tools.calendar_write.execute({ action: 'goal_idea', goal_id: progressId, text: '第三条点子' })
check('open ideas are counted', openIdeas?.goal?.ideaOpen === 3, openIdeas?.goal?.ideaOpen)
const usedUp = await tools.calendar_write.execute({
  action: 'goal_idea_edit', goal_id: progressId, idea_id: ideaTwo.idea.id, done: true,
})
check('an idea can be marked used up', usedUp?.idea?.done === true
  && usedUp?.goal?.ideaOpen === 2, usedUp?.goal?.ideaOpen)
check('marking one used up keeps it on the shelf',
  (usedUp?.goal?.ideas ?? []).some(idea => idea.id === ideaTwo.idea.id), usedUp?.goal?.ideas)
const revived = await tools.calendar_write.execute({
  action: 'goal_idea_edit', goal_id: progressId, idea_id: ideaTwo.idea.id, done: false,
})
check('a used-up idea can come back', revived?.idea?.done === false && revived?.goal?.ideaOpen === 3, revived?.goal?.ideaOpen)
const rewrittenIdea = await tools.calendar_write.execute({
  action: 'goal_idea_edit', goal_id: progressId, idea_id: ideaOne.idea.id, text: '改成上下两栏',
})
check('an idea can be reworded', rewrittenIdea?.idea?.text === '改成上下两栏'
  && rewrittenIdea?.previous?.text === '把抽屉做成左右两栏：左边现状，右边点子', rewrittenIdea)
const blankIdea = await tools.calendar_write.execute({
  action: 'goal_idea_edit', goal_id: progressId, idea_id: ideaOne.idea.id, text: '   ',
})
check('an idea cannot be blanked',
  blankIdea?.ok === false && blankIdea?.code === 'invalid_text', blankIdea)
const movedIdea = await tools.calendar_write.execute({
  action: 'goal_idea_edit', goal_id: progressId, idea_id: ideaOne.idea.id, order: 99,
})
check('an idea can be reordered', movedIdea?.idea?.order === 99, movedIdea?.idea)
const noIdea = await tools.calendar_write.execute({ action: 'goal_idea', goal_id: progressId, text: ' ' })
check('an empty idea is rejected',
  noIdea?.ok === false && noIdea?.code === 'invalid_text', noIdea)
const ghostIdea = await tools.calendar_write.execute({ action: 'goal_idea', goal_id: 'nope', text: 'x' })
check('an idea needs a real goal',
  ghostIdea?.ok === false && ghostIdea?.code === 'not_found', ghostIdea)
const droppedIdea = await tools.calendar_write.execute({
  action: 'goal_idea_delete', goal_id: progressId, idea_id: openIdeas.idea.id,
})
check('an idea can be deleted', droppedIdea?.ok === true
  && (droppedIdea?.goal?.ideas ?? []).every(idea => idea.id !== openIdeas.idea.id), droppedIdea?.goal?.ideas)
const ideasInRead = await tools.calendar_read.execute({ from: day, to: day })
const readIdeas = (ideasInRead?.goals ?? []).find(goal => goal.id === progressId)
check('read carries the ideas', (readIdeas?.ideas ?? []).length === 2
  && readIdeas?.ideasTotal === 2, readIdeas?.ideas)
check('read documents the idea rules',
  typeof ideasInRead?.rules?.goalIdeas === 'string' && ideasInRead.rules.goalIdeas.includes('goal_idea'),
  ideasInRead?.rules?.goalIdeas)
// Hand-edited junk on the shelf must not break the panel either.
const ideaFile = JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8'))
ideaFile.goals.find(goal => goal.id === progressId).ideas = [
  { text: '手改的一条点子' }, { text: '   ' }, 'junk', { text: '带状态的', done: 'yes', order: 'nope' },
]
await writeFile(process.env.DSH_CALENDAR_FILE, JSON.stringify(ideaFile))
const healedIdeas = await tools.calendar_read.execute({ from: day, to: day })
const healedIdeaGoal = (healedIdeas?.goals ?? []).find(goal => goal.id === progressId)
check('hand-edited ideas are normalized',
  (healedIdeaGoal?.ideas ?? []).length === 2
  && healedIdeaGoal.ideas.every(idea => typeof idea.id === 'string' && typeof idea.at === 'string'
    && Number.isFinite(idea.order) && idea.done === false), healedIdeaGoal?.ideas)

// A hand-edited document must not break the panel here either.
const handEditedGoal = JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8'))
const target = handEditedGoal.goals.find(item => item.id === progressId)
target.progressLog = [{ text: '手改的一条' }, { text: '   ' }, 'junk', { text: '没有时间的一条', kind: 'galaxy' }]
target.progress = null
await writeFile(process.env.DSH_CALENDAR_FILE, JSON.stringify(handEditedGoal))
const healedGoalRead = await tools.calendar_read.execute({ from: day, to: day })
const healedGoal = (healedGoalRead?.goals ?? []).find(item => item.id === progressId)
check('hand-edited goal progress is normalized',
  healedGoal?.progress === '' && (healedGoal?.progressLog ?? []).length === 2
  && healedGoal.progressLog.every(entry => typeof entry.id === 'string' && typeof entry.at === 'string')
  && healedGoal.progressLog[1].kind === 'progress', healedGoal)

// Goals can be filed into boxes. A box holds both kinds of goal, a goal lives in
// at most one box, and a loose goal is a legitimate state, not a missing field.
const reading = await tools.calendar_write.execute({ action: 'goal_group_add', title: '读书阅读', icon_text: '📚' })
check('a box can be created', typeof reading?.group?.id === 'string' && reading.group.count === 0, reading)
const courses = await tools.calendar_write.execute({ action: 'goal_group_add', title: '课程学习' })
const projects = await tools.calendar_write.execute({ action: 'goal_group_add', title: '项目推进' })
check('boxes start empty and independent',
  courses?.group?.id !== reading?.group?.id && projects?.group?.count === 0, [reading?.group, courses?.group])

const inReading = await tools.calendar_write.execute({
  action: 'goal_add', title: '读《影响力》', goal_kind: 'practice', group_id: reading.group.id,
})
check('a goal can be created straight into a box', inReading?.goal?.groupId === reading.group.id, inReading?.goal)
const unknownBox = await tools.calendar_write.execute({
  action: 'goal_add', title: '无主之书', group_id: 'no-such-box',
})
check('creating into a missing box is rejected',
  unknownBox?.ok === false && unknownBox?.code === 'not_found', unknownBox)

const mixed = await tools.calendar_write.execute({
  action: 'goal_add', title: '重写课程大纲', goal_kind: 'work', rounds: 3, group_id: reading.group.id,
})
check('a box holds work goals too', mixed?.goal?.kind === 'work' && mixed?.goal?.groupId === reading.group.id, mixed?.goal)
check('a box counts its goals', (await get(day, day)).payload?.state?.goalGroups
  ?.find(group => group.id === reading.group.id)?.count === 2,
  (await get(day, day)).payload?.state?.goalGroups)

const moved = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: mixed.goal.id, group_id: courses.group.id,
})
check('a goal can move between boxes', moved?.goal?.groupId === courses.group.id, moved?.goal)
const secondBox = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: mixed.goal.id, group_id: projects.group.id,
})
check('moving again leaves it in exactly one box', secondBox?.goal?.groupId === projects.group.id
  && (await get(day, day)).payload?.state?.goalGroups?.find(group => group.id === courses.group.id)?.count === 0,
  secondBox?.goal)

const unfiled = await tools.calendar_write.execute({ action: 'goal_update', goal_id: mixed.goal.id, group_id: null })
check('a goal can be left loose on the page', unfiled?.goal?.groupId === null, unfiled?.goal)
const renamed = await tools.calendar_write.execute({
  action: 'goal_group_update', group_id: courses.group.id, title: '课程与讲座',
})
check('a box can be renamed', renamed?.group?.title === '课程与讲座', renamed?.group)
const blankRename = await tools.calendar_write.execute({
  action: 'goal_group_update', group_id: courses.group.id, title: '   ',
})
check('a box title cannot be blanked',
  blankRename?.ok === false && blankRename?.code === 'invalid_title', blankRename)

const reordered = await tools.calendar_write.execute({
  action: 'goal_group_order', group_ids: [projects.group.id, reading.group.id, courses.group.id],
})
check('boxes can be reordered in one call',
  (reordered?.groups ?? []).map(group => group.id).join(',')
  === [projects.group.id, reading.group.id, courses.group.id].join(','), reordered?.groups)
check('order survives a read',
  (await get(day, day)).payload?.state?.goalGroups?.map(group => group.id).join(',')
  === [projects.group.id, reading.group.id, courses.group.id].join(','),
  (await get(day, day)).payload?.state?.goalGroups)
const badOrder = await tools.calendar_write.execute({ action: 'goal_group_order', group_ids: ['nope'] })
check('reordering onto a missing box is rejected',
  badOrder?.ok === false && badOrder?.code === 'not_found', badOrder)

// Deleting a box must never take its goals with it.
const doomed = await tools.calendar_write.execute({ action: 'goal_group_add', title: '临时盒子' })
const trapped = await tools.calendar_write.execute({
  action: 'goal_add', title: '盒子里的一本书', group_id: doomed.group.id,
})
const droppedBox = await tools.calendar_write.execute({
  action: 'goal_group_delete', group_id: doomed.group.id,
})
check('deleting a box reports the goals it freed',
  droppedBox?.ok === true && (droppedBox?.freed ?? []).includes(trapped.goal.id), droppedBox)
const survivor = await tools.calendar_read.execute({ from: day, to: day })
const freedGoal = (survivor?.goals ?? []).find(goal => goal.id === trapped.goal.id)
check('a freed goal survives as loose', freedGoal !== undefined && freedGoal.groupId === null, freedGoal)
check('the deleted box is gone',
  (survivor?.goalGroups ?? []).every(group => group.id !== doomed.group.id), survivor?.goalGroups)

check('read documents the box rules',
  typeof survivor?.rules?.goalGroups === 'string' && survivor.rules.goalGroups.includes('goal_group_add'),
  survivor?.rules?.goalGroups)

// A hand-edited file may point a goal at a box that no longer exists.
const orphanBoxFile = JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8'))
orphanBoxFile.goals.find(goal => goal.id === trapped.goal.id).groupId = 'ghost-box'
orphanBoxFile.goalGroups.push({ title: '没有名字的盒子' }, { id: 'keep-me', title: '留下的盒子', order: 'nonsense' })
await writeFile(process.env.DSH_CALENDAR_FILE, JSON.stringify(orphanBoxFile))
const healedBoxes = await tools.calendar_read.execute({ from: day, to: day })
check('a goal pointing at a missing box becomes loose',
  (healedBoxes?.goals ?? []).find(goal => goal.id === trapped.goal.id)?.groupId === null,
  (healedBoxes?.goals ?? []).find(goal => goal.id === trapped.goal.id))
check('a hand-edited box is normalized',
  (healedBoxes?.goalGroups ?? []).some(group => group.id === 'keep-me' && group.order === null)
  && (healedBoxes?.goalGroups ?? []).every(group => typeof group.title === 'string' && group.title.length > 0),
  healedBoxes?.goalGroups)

/* ----------------------------------------------------------------- colour ---
 * A block is coloured by the goal it belongs to, so the goal's colour has to be
 * present, distinct, and safe to paint with. These are the three facts the panel
 * now depends on.
 */
const firstTwo = await tools.calendar_read.execute({ from: day, to: day })
const colourGoals = firstTwo?.goals ?? []
check('every goal carries a colour', colourGoals.every(goal => /^#[0-9a-f]{6}$/i.test(goal.color ?? '')),
  colourGoals.map(goal => goal.color))
// New goals must not all be the same blue: the block colour would then say
// nothing at all, which is the failure mode that made the old category useless.
const colourOne = await tools.calendar_write.execute({ action: 'goal_add', title: '配色实验甲' })
const colourTwo = await tools.calendar_write.execute({ action: 'goal_add', title: '配色实验乙' })
check('a new goal gets its own generated colour',
  colourOne?.goal?.color !== colourTwo?.goal?.color,
  [colourOne?.goal?.color, colourTwo?.goal?.color])
// The colour is generated, not picked off a fixed list: a dozen goals still have
// to look like a dozen, which a recycled 8-entry palette could not deliver.
const manyGoals = []
for (let index = 0; index < 12; index += 1) {
  const made = await tools.calendar_write.execute({ action: 'goal_add', title: `配色实验${index}` })
  manyGoals.push(made?.goal?.color)
}
const allColours = [colourOne?.goal?.color, colourTwo?.goal?.color, ...manyGoals]
check('generated colours are valid hex', allColours.every(color => /^#[0-9a-f]{6}$/i.test(color ?? '')), allColours)
check('generated colours do not repeat a fixed palette slot',
  new Set(allColours).size >= 10, new Set(allColours).size)
check('a goal colour can be chosen explicitly',
  (await tools.calendar_write.execute({ action: 'goal_update', goal_id: colourOne.goal.id, color: '#e5484d' }))
    ?.goal?.color === '#e5484d')
// An invalid colour must be ignored rather than written: it would otherwise
// paint every block of that goal with a value the browser throws away.
const junkColour = await tools.calendar_write.execute({
  action: 'goal_update', goal_id: colourOne.goal.id, color: 'red;}body{display:none',
})
check('an invalid goal colour is refused, not stored',
  junkColour?.goal?.color === '#e5484d', junkColour?.goal?.color)

// An old file (version 2) created every goal with the same blue. Reading it has
// to spread them over the palette once, or the new block colour is meaningless.
const oldFile = JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8'))
oldFile.version = 2
for (const stored of oldFile.goals) stored.color = '#4f7cff'
await writeFile(process.env.DSH_CALENDAR_FILE, JSON.stringify(oldFile))
const migrated = await tools.calendar_read.execute({ from: day, to: day })
const migratedColours = (migrated?.goals ?? []).map(goal => goal.color)
check('an old all-blue page is spread over the palette',
  new Set(migratedColours).size > 1 && migratedColours.length === (migrated?.goals ?? []).length,
  migratedColours)
// The version is stamped by the next write, so a page that is only ever read
// keeps re-deriving the same spread (deterministic, in creation order) until
// something is saved. One mutation is enough to record it for good.
await tools.calendar_write.execute({ action: 'goal_update', goal_id: migrated.goals[0].id, note: '写一下就会落盘' })
check('the migration is recorded so it never runs twice',
  Number(JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8')).version) >= 5)

/* --------------------------------------------------------- rounds -> track ---
 * Version 4 removed rounds. An old file's "work" goal carries round state; on
 * read it must come back as a TRACKED goal (that was what "work" meant: the one
 * being pushed forward), and the round fields must be gone rather than lingering
 * as data the panel has stopped honouring.
 */
const roundFile = JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8'))
roundFile.version = 3
roundFile.goals = [
  {
    id: 'legacy-work', title: '旧的工作目标', kind: 'work', color: '#4f7cff',
    round: 4, rounds: 9, roundStartedAt: shift(day, -12), roundLog: [{ round: 3, at: shift(day, -12) }],
    done: false, progress: '', blockers: '', progressLog: [], ideas: [],
  },
  {
    id: 'legacy-practice', title: '旧的练习目标', kind: 'practice', color: '#12a594',
    done: false, progress: '', blockers: '', progressLog: [], ideas: [],
  },
]
await writeFile(process.env.DSH_CALENDAR_FILE, JSON.stringify(roundFile))
const migratedRounds = await tools.calendar_read.execute({ from: day, to: day })
const migratedWork = (migratedRounds?.goals ?? []).find(goal => goal.id === 'legacy-work')
const migratedPractice = (migratedRounds?.goals ?? []).find(goal => goal.id === 'legacy-practice')
check('a legacy work goal becomes tracked', migratedWork?.tracking?.every === 7, migratedWork)
// Version 5 regenerates any goal still sitting on a fixed palette slot, so an
// imported page reads as distinct hues instead of eight recycled colours.
check('palette colours are regenerated on the first read',
  migratedWork?.color !== undefined && /^#[0-9a-f]{6}$/i.test(migratedWork.color)
  && migratedWork.color !== '#4f7cff' && migratedPractice?.color !== '#12a594',
  [migratedWork?.color, migratedPractice?.color])
check('the legacy round start seeds the last touch',
  migratedWork?.tracking?.lastTouch === shift(day, -12), migratedWork?.tracking)
check('an old round number is not reported any more',
  migratedWork?.round === undefined && migratedWork?.rounds === undefined, migratedWork)
check('a legacy practice goal stays untracked', migratedPractice?.tracking === null, migratedPractice)
// The cleanup is in-memory until something saves; one write is enough to make
// the file stop carrying round data the panel no longer honours.
await tools.calendar_write.execute({ action: 'goal_update', goal_id: 'legacy-work', note: '落一次盘' })
const roundFileAfter = JSON.parse(await readFile(process.env.DSH_CALENDAR_FILE, 'utf8'))
check('round fields are dropped on the next write',
  roundFileAfter.goals.every(goal => goal.round === undefined && goal.roundLog === undefined),
  roundFileAfter.goals.map(goal => ({ round: goal.round, roundLog: goal.roundLog })))

/* ------------------------------------------------------------ block kind ---
 * The panel no longer offers a block category. The Host still accepts `kind`
 * (old data and old callers keep working), but editing a block without one must
 * not silently relabel it.
 */
const kindBlock = await post({
  action: 'add', date: shift(day, 20), period: 'evening', slot: 1, title: '旧数据的块', kind: 'review',
})
check('a block still accepts a legacy kind', kindBlock.payload?.block?.kind === 'review', kindBlock.payload?.block)
const kindEdit = await post({ action: 'edit', block_id: kindBlock.payload.block.id, title: '改了个标题' })
check('editing without kind keeps the stored kind',
  kindEdit.payload?.block?.kind === 'review' && kindEdit.payload?.block?.title === '改了个标题',
  kindEdit.payload?.block)
check('read documents that the block kind is legacy',
  typeof migrated?.rules?.blockKind === 'string' && migrated.rules.blockKind.includes('legacy'),
  migrated?.rules?.blockKind)

function shift(value, count) {
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(y, m - 1, d + count)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

await rm(dir, { recursive: true, force: true })
console.log(failures.length === 0 ? '\nALL PASS' : `\n${failures.length} FAILED: ${failures.join(', ')}`)
process.exitCode = failures.length === 0 ? 0 : 1
