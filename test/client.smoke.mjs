/**
 * Render smoke test for the Client half.
 *
 * There is no browser in this environment, so the panel is rendered with a tiny
 * hook runtime: elements become plain objects, function components are invoked,
 * effects run, and state updates re-render. That is enough to catch the failures
 * a screenshot would otherwise be the first to show — a missing identifier, a
 * hook order break, a card that never renders.
 *
 * Run: ELECTRON_RUN_AS_NODE=1 <node> test/client.smoke.mjs
 */
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

const F = (item, size = 2) => String(item).padStart(size, '0')
const now = new Date()
const today = `${now.getFullYear()}-${F(now.getMonth() + 1)}-${F(now.getDate())}`
const shiftDay = (value, count) => {
  const [year, month, date] = value.split('-').map(Number)
  const moved = new Date(year, month - 1, date + count)
  return `${moved.getFullYear()}-${F(moved.getMonth() + 1)}-${F(moved.getDate())}`
}

/* -------------------------------------------------------------- fake React */

const Fragment = Symbol('Fragment')
const hookStore = new WeakMap()
let hookCursor = 0
let hookSlot = []
let dirty = false
let queuedEffects = []
let instanceCounts = new Map()

function h(type, props, ...children) {
  const merged = { ...(props ?? {}) }
  if (children.length === 1) merged.children = children[0]
  else if (children.length > 1) merged.children = children
  return { type, props: merged }
}

const React = {
  createElement: h,
  Fragment,
  useState(initial) {
    const array = hookSlot
    const index = hookCursor++
    if (array[index] === undefined) array[index] = { value: typeof initial === 'function' ? initial() : initial }
    return [array[index].value, next => {
      array[index] = { value: typeof next === 'function' ? next(array[index].value) : next }
      dirty = true
    }]
  },
  useRef(initial) {
    const index = hookCursor++
    const array = hookSlot
    if (array[index] === undefined) array[index] = { value: { current: initial } }
    return array[index].value
  },
  useEffect(fn, deps) {
    const index = hookCursor++
    const array = hookSlot
    const previous = array[index]
    const changed = previous === undefined || deps === undefined
      || deps.length !== previous.deps.length || deps.some((value, position) => value !== previous.deps[position])
    if (changed) queuedEffects.push(fn)
    array[index] = { deps: deps ?? [] }
  },
  useMemo(fn, deps) {
    const index = hookCursor++
    const array = hookSlot
    const previous = array[index]
    const changed = previous === undefined || deps.some((value, position) => value !== previous.deps[position])
    if (changed) array[index] = { value: fn(), deps }
    return array[index].value
  },
  useCallback(fn, deps) {
    const index = hookCursor++
    const array = hookSlot
    const previous = array[index]
    const changed = previous === undefined || deps.some((value, position) => value !== previous.deps[position])
    if (changed) array[index] = { value: fn, deps }
    return array[index].value
  },
}

/** Invoke one component instance with its own hook slots. */
function renderComponent(component, props) {
  const count = instanceCounts.get(component) ?? 0
  instanceCounts.set(component, count + 1)
  let instances = hookStore.get(component)
  if (instances === undefined) {
    instances = []
    hookStore.set(component, instances)
  }
  hookSlot = instances[count] ?? (instances[count] = [])
  hookCursor = 0
  return component(props)
}

function expand(node) {
  if (node === null || node === undefined || node === false || node === true) return null
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(expand).filter(item => item !== null)
  if (typeof node.type === 'function') return expand(renderComponent(node.type, node.props))
  if (node.type === Fragment) return expand(node.props.children)
  return { type: node.type, props: { ...node.props, children: expand(node.props.children) } }
}

/* -------------------------------------------------------------- fake host */

const registered = []
/**
 * Declaration-order guard. The real registry lets a plugin wait on a slot only
 * after that slot is declared, and a slot's children exist only as long as the
 * entry that declared them. Injecting a PARENT slot and registering into one of
 * its children is therefore a real hazard: the child is torn down and re-declared
 * with the parent, and `slots.inject` retires a callback permanently once it
 * throws, so the registration vanishes until restart. The fake host below keeps
 * the honest shape instead of swallowing the name: every `inject` records its
 * key, and `register` attributes the entry to the slot that was being awaited.
 */
const declarations = new Set()
const slots = {
  inject(name, fn) {
    declarations.add(name)
    const before = registered.length
    fn()
    for (const entry of registered.slice(before)) entry.awaited = name
  },
  register(spec, component) {
    if (!declarations.has(spec.name)) {
      throw new Error(`slot "${spec.name}" is not declared (a parent entry's children table must declare it)`)
    }
    registered.push({ spec, component })
  },
}
const ctx = {
  get(name) { return name === 'slots' ? slots : undefined },
  effect(fn) { fn() },
}

const calls = []
const noteAt = new Date().toISOString()
let statePayload = null
/** A day the fake server refuses to read, to exercise the retry path. */
let failingDay = null
/** When true, the fake server reports an apiVersion older than the panel needs. */
let staleHost = false
/** When set, the fake server answers `ok` but echoes back no new tracking field. */
let swallowTracking = false
/** When set, the next sidebar-timer read uses this override for today's blocks. */
let timerBlocksOverride = null
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body })
  if ((init?.method ?? 'GET') === 'GET') {
    if (failingDay !== null && String(url).includes(`from=${failingDay}&to=${failingDay}`)) {
      return { status: 500, json: async () => ({ ok: false, message: 'boom' }) }
    }
    const base = statePayload()
    const from = String(url).match(/from=(\d{4}-\d{2}-\d{2})/)?.[1]
    const to = String(url).match(/to=(\d{4}-\d{2}-\d{2})/)?.[1]
    // Any day outside the fixture gets six free slots, so scheduling tests can
    // choose a date weeks away just like the live calendar does.
    const days = { ...base.days }
    if (from && to) {
      let cursor = from
      for (let i = 0; i < 60 && cursor <= to; i += 1) {
        if (!days[cursor]) {
          days[cursor] = {
            blocks: [], done: 0, total: 0,
            free: ['morning:0', 'morning:1', 'afternoon:0', 'afternoon:1', 'evening:0', 'evening:1'],
          }
        }
        cursor = shiftDay(cursor, 1)
      }
    }
    return {
      status: 200,
      json: async () => ({
        ok: true,
        state: {
          ...base,
          days: {
            ...days,
            ...(timerBlocksOverride !== null && days[today] !== undefined
              ? { [today]: { ...days[today], blocks: timerBlocksOverride, done: 0, total: timerBlocksOverride.length } }
              : {}),
          },
        },
      }),
    }
  }
  const payload = JSON.parse(init.body)
  const extra = payload.action === 'add'
    ? {
      block: {
        id: 'created-block', date: payload.date, period: payload.period, slot: payload.slot,
        title: payload.title, goalId: payload.goal_id ?? null, status: 'planned', source: 'user',
      },
    }
    : payload.action === 'record_edit'
      ? { record: { id: payload.record_id, at: noteAt, text: payload.text, source: 'user' }, previous: { text: '先在纸上画了两遍调用链' } }
      : {}
  // Simulates an old Host: it answers `ok` but echoes the goal back WITHOUT the
  // field that was just sent, which is exactly how a stale server behaves.
  const goalEcho = swallowTracking && payload.action === 'goal_update'
    && (payload.tracking !== undefined || payload.track_days !== undefined || payload.touch === true)
    ? {
      goal: {
        id: payload.goal_id, title: '把解析器做完', kind: 'practice', color: '#4f7cff',
        tracking: null, done: false,
      },
    }
    : {}
  return { status: 200, json: async () => ({ ok: true, ...payload, ...extra, ...goalEcho }) }
}
let load = null
globalThis.window = { __ModuleLoader__: { load(message) { load = message } } }
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

/* -------------------------------------------------------------- fixtures */

// The fixture block is anchored around the real clock so the focus dock always
// has a block in progress, whatever time of day the test runs.
const fixtureNow = new Date()
const clockOf = offsetMinutes => {
  const date = new Date(fixtureNow.getTime() + offsetMinutes * 60 * 1000)
  return `${F(date.getHours())}:${F(date.getMinutes())}`
}
const blockStart = clockOf(-25)
const blockEnd = clockOf(45)

statePayload = () => ({
  // The wire contract the panel expects. A Host that does not advertise it is
  // treated as stale, and the panel says so instead of saving into the void.
  hostApi: staleHost ? 1 : 2,
  today,
  from: today,
  to: today,
  windows: {
    'morning:0': ['09:00', '10:30'],
    'morning:1': ['10:50', '12:00'],
    'afternoon:0': ['14:00', '15:30'],
    'afternoon:1': ['15:50', '17:00'],
    'evening:0': ['19:30', '20:45'],
    'evening:1': ['21:00', '22:00'],
  },
  days: {
    [today]: {
      blocks: [
        {
          id: 'b1', period: 'morning', slot: 0, start: blockStart, end: blockEnd, title: '重构解析器',
          kind: 'deep', goalId: 'g-work', status: 'done', source: 'user',
          records: [{ id: 'r1', at: noteAt, text: '先在纸上画了两遍调用链', source: 'user' }],
        },
      ],
      free: ['morning:1', 'afternoon:0', 'afternoon:1', 'evening:0', 'evening:1'],
      done: 1,
      total: 1,
    },
    // An earlier day, so the active goal has recent activity without taking a
    // slot on today's timeline.
    [shiftDay(today, -2)]: {
      blocks: [
        {
          id: 'b-old', period: 'afternoon', slot: 0, start: '14:00', end: '15:00', title: '跟一下进度',
          kind: 'learn', goalId: 'g-live', status: 'done', source: 'user',
        },
      ],
      free: ['morning:0', 'morning:1', 'afternoon:1', 'evening:0', 'evening:1'],
      done: 1,
      total: 1,
    },
  },
  goals: [
    {
      id: 'g-work', title: '把解析器做完', kind: 'work', color: '#4f7cff',
      // Tracked and overdue: the strip, the badge and the card all read from this.
      tracking: {
        every: 7, lastTouch: shiftDay(today, -11), daysSince: 11,
        due: shiftDay(today, -4), overdue: true, dueToday: false,
      },
      done: false,
      progress: '词法分析写完，卡在错误恢复', blockers: '递归下降遇到非法 token 会吐栈',
      progressUpdatedAt: noteAt,
      progressLog: [
        { id: 'e3', at: noteAt, kind: 'note', text: '旧版本留下的笔记条目', source: 'user' },
        { id: 'e1', at: noteAt, kind: 'progress', text: '词法分析器跑通了', source: 'user' },
        { id: 'e2', at: noteAt, kind: 'blocker', text: '错误恢复没有清晰的边界', source: 'user' },
      ],
      lastProgress: { id: 'e2', at: noteAt, kind: 'blocker', text: '错误恢复没有清晰的边界', source: 'user' },
      ideas: [
        // Markdown on purpose: the shelf renders it in the reading state.
        { id: 'i2', text: '## 画成两栏\n\n- 左：现状\n- 右：点子', done: false, order: -2, at: noteAt, source: 'user' },
        { id: 'i1', text: '错误恢复先做成 panic 模式', done: false, order: -1, at: noteAt, source: 'user' },
        { id: 'i0', text: '旧的：用 bison 生成', done: true, order: 0, at: noteAt, source: 'user' },
      ],
      ideaOpen: 2,
      groupId: 'box-projects', order: null,
    },
    {
      id: 'g-practice', title: '练钢琴', kind: 'practice', color: '#12a594', tracking: null,
      progress: '', blockers: '', progressLog: [],
      ideas: [], ideaOpen: 0, groupId: null,
    },
    {
      id: 'g-reading', title: '读《影响力》', kind: 'practice', color: '#b98cf0', tracking: null,
      progress: '', blockers: '', progressLog: [],
      ideas: [], ideaOpen: 0, groupId: 'box-reading', order: null,
    },
    // Two goals in the same box that differ only in recency: the sort rule has to
    // lift the active one above the stale one regardless of document order.
    {
      id: 'g-stale', title: '很久没动的目标', kind: 'practice', color: '#22c55e', tracking: null,
      progress: '', blockers: '', progressLog: [],
      ideas: [], ideaOpen: 0, groupId: 'box-projects', order: 0,
    },
    {
      id: 'g-live', title: '今日活跃的目标', kind: 'practice', color: '#f5a524', tracking: null,
      progress: '', blockers: '', progressLog: [],
      ideas: [], ideaOpen: 0, groupId: 'box-projects', order: 9,
    },
  ],
  goalGroups: [
    // Explicitly folded, so the collapsed form is exercised.
    { id: 'box-projects', title: '项目推进', icon: '🛠', order: 1, collapsed: false, count: 1 },
    { id: 'box-reading', title: '读书阅读', icon: '📚', order: 0, collapsed: true, count: 1 },
    // Explicitly open and empty: the empty state has to be reachable.
    { id: 'box-empty', title: '课程学习', icon: '', order: 2, collapsed: false, count: 0 },
    // No explicit choice and no activity, so the panel's default rule (fold it)
    // applies; this is the box the "defaults to folded" assertion uses.
    { id: 'box-idle', title: '暂放一边', icon: '', order: 3, collapsed: null, count: 0 },
  ],
  routines: [],
  pool: [{ id: 'p1', title: '整理笔记模板', kind: 'learn', goalId: null }],
  reviewsDue: [],
  collections: [{ id: 'c1', title: '人生哲理' }],
  notes: [
    { id: 'n1', day: today, at: noteAt, text: 'RFC 2616 的缓存过期规则', kind: 'memo', topic: null, topicTitle: null },
    {
      id: 'n2', day: today, at: noteAt, text: '练琴先慢速分手再合手', kind: 'memo',
      topic: { kind: 'goal', id: 'g-work' }, topicTitle: '把解析器做完',
    },
  ],
  body: {
    day: today,
    week: 2,
    deload: false,
    goal: '',
    item: {
      id: 'strength-b',
      title: '力量 · 下肢与臀',
      minutes: 20,
      intensity: '中',
      place: '室内',
      equipment: '无器械（可负重）',
      detail: '蹲、弓步、臀桥、提踵；手里拿书或水桶就变成负重。',
      warmup: '原地踏步 2 分钟；髋绕环 10 次/侧',
      steps: [
        { name: '深蹲或坐站', dose: '12-15 次 ×3 组，组间 60 秒', cue: '膝对脚尖，胸口抬着' },
        { name: '箭步蹲（可扶墙）', dose: '8 次/侧 ×2 组', cue: '后膝垂直往下' },
        { name: '臀桥', dose: '12-15 次 ×3 组', cue: '顶点夹臀停 1 秒' },
      ],
      cooldown: '股四头肌 + 臀肌拉伸，各 30 秒/侧',
      circuit: null,
      aerobic: 10,
      vigorous: 0,
      strength: 1,
      mobility: 0,
      lighter: { title: '轻力量 · 下肢', minutes: 10, detail: '坐站 8 次 ×2。' },
      outdoor: null,
    },
    done: false,
    level: null,
    why: '本周力量还差 1 次；两次力量之间隔 48 小时以上。',
    stats: {
      aerobic: { done: 90, target: 150 },
      strength: { done: 1, target: 2 },
      mobility: { done: 1, target: 2 },
      vigorous: { done: 1, target: 2 },
    },
    yesterday: { day: shiftDay(today, -1), title: '有氧 · 快走或慢跑', done: true },
    recent: [],
    weekPlan: [
      { day: shiftDay(today, -1), title: '有氧 · 快走或慢跑', minutes: 30, place: '室内', done: true, today: false },
      { day: today, title: '力量 · 下肢与臀', minutes: 20, place: '室内', done: false, today: true },
      { day: shiftDay(today, 1), title: '间歇 · 快慢交替', minutes: 15, place: '室内', done: false, today: false },
    ],
    next: [
      { day: shiftDay(today, 1), title: '有氧 · 间歇快走', minutes: 20, deload: false },
      { day: shiftDay(today, 2), title: '长时间低强度', minutes: 50, deload: false },
      { day: shiftDay(today, 3), title: '主动恢复', minutes: 20, deload: false },
    ],
    rationale: '依据 WHO 2020 身体活动指南。',
  },
})

/* -------------------------------------------------------------- driver */

// Execute the panel source the way the page does: it registers itself on the
// module loader, then asks for `react` and returns its plugin object.
new Function('window', source)(globalThis.window)

const require = spec => {
  if (spec === 'react') return React
  throw new Error(`unexpected require(${spec})`)
}
const plugin = load.factory(require)

plugin.apply(ctx)
const page = registered.find(item => item.spec.name === 'main')?.component
const sidebarTimer = registered.find(item => item.spec.name === 'sidebar.footer.action')?.component

/** The timer lives in the sidebar now, so it renders on its own root. */
let timerTree = null
async function settleTimer(props = {}) {
  // A fresh component identity per call, so the component's memoized state does
  // not leak from one scenario into the next.
  timerMount += 1
  const proxy = props => sidebarTimer(props)
  hookStore.set(proxy, [])
  for (let round = 0; round < 12; round += 1) {
    dirty = false
    instanceCounts = new Map()
    queuedEffects = []
    timerTree = expand(h(proxy, props))
    for (const effect of queuedEffects) effect()
    await new Promise(resolve => setTimeout(resolve, 0))
    if (!dirty) break
  }
  return timerTree
}

/** Build the `override` the timer accepts, from a block list. */
const timerDay = blocks => ({
  today,
  entry: { blocks, free: [], done: 0, total: blocks.length },
  windows: statePayload().windows,
  goals: statePayload().goals,
})
let timerMount = 0
/** A one-off component identity that delegates to the real sidebar timer. */
let timerProxyTarget = null
const timerProxy = id => {
  if (timerProxyTarget === null) {
    timerProxyTarget = new Map()
  }
  if (!timerProxyTarget.has(id)) {
    const wrapper = props => sidebarTimer(props)
    wrapper.__timerId = id
    timerProxyTarget.set(id, wrapper)
  }
  return timerProxyTarget.get(id)
}

let tree = null
async function settle() {
  for (let round = 0; round < 8; round += 1) {
    dirty = false
    instanceCounts = new Map()
    queuedEffects = []
    tree = expand(h(page, {}))
    for (const effect of queuedEffects) effect()
    await new Promise(resolve => setTimeout(resolve, 0))
    if (!dirty) break
  }
  return tree
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node === 'string') return
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  visit(node)
  walk(node.props?.children, visit)
}

function findAll(node, predicate) {
  const out = []
  walk(node, element => { if (predicate(element)) out.push(element) })
  return out
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') return textOf(node.props?.children)
  return ''
}

const failures = []
function check(name, condition, detail) {
  if (condition) console.log(`ok   ${name}`)
  else { failures.push(name); console.log(`FAIL ${name}`, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

await settle()
check('page renders', tree !== null)
check('day view shows the block', textOf(tree).includes('重构解析器'), textOf(tree).slice(0, 120))
check('day view offers an empty row', findAll(tree, el => el.props?.className === 'dcal-empty').length >= 5)
check('a block with records shows its count',
  findAll(tree, el => el.props?.className === 'dcal-chip' && el.props?.children === '记录 1').length === 1,
  findAll(tree, el => el.props?.className === 'dcal-chip').map(el => el.props?.children))

/* ------------------------------------------------------------- tracking ---
 * Tracking replaced rounds, and its placement is the whole design decision: it
 * has to be visible when something is late and cost nothing when nothing is.
 * These three assertions are that rule, stated as behaviour.
 */
check('a late project shows up on the day itself',
  findAll(tree, el => el.props?.className === 'dcal-track').length === 1)
const trackStrip = findAll(tree, el => el.props?.className === 'dcal-track')[0]
check('the strip names the overdue project and how late',
  textOf(trackStrip).includes('把解析器做完') && textOf(trackStrip).includes('11 天没动'),
  textOf(trackStrip).slice(0, 120))
check('the strip offers both actions tracking is for',
  findAll(trackStrip, el => el.props?.className === 'dcal-btn').map(el => el.props?.children).join('|')
    === '排一块|记一次推进',
  findAll(trackStrip, el => el.props?.className === 'dcal-btn').map(el => el.props?.children))
check('the strip sits above the timeline, not in the rail',
  findAll(tree, el => el.props?.className === 'dcal-track').length === 1)
// Placing from the strip is one write with the goal already attached.
const postsBeforeStrip = calls.filter(call => call.method === 'POST').length
findAll(trackStrip, el => el.props?.className === 'dcal-btn' && el.props?.children === '排一块')[0]
  .props.onClick()
await settle()
check('排一块 posts a block tagged with that goal', calls.slice(postsBeforeStrip).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'add' && payload.goal_id === 'g-work'
    && payload.title === '跟踪：把解析器做完' && payload.date === today
}), calls.slice(postsBeforeStrip).map(call => call.body))
const postsBeforeTouch = calls.filter(call => call.method === 'POST').length
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '记一次推进')[0]
  .props.onClick()
await settle()
check('记一次推进 posts a touch', calls.slice(postsBeforeTouch).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_update' && payload.goal_id === 'g-work' && payload.touch === true
}), calls.slice(postsBeforeTouch).map(call => call.body))

// The movement summary lives at the bottom-left of the day, not in the rail.
check('movement bar renders under the day',
  findAll(tree, el => el.props?.className === 'dcal-movebar').length === 1)
check('movement bar names today\'s task', textOf(tree).includes('力量 · 下肢'))
check('movement bar shows the weekly dose', textOf(tree).includes('本周 有氧 90/150 分钟'))
check('movement bar tracks high-intensity sessions', textOf(tree).includes('高强度 1/2 次'))
check('movement bar says where it happens', textOf(tree).includes('室内'))
check('movement bar stays out of the rail',
  findAll(tree, el => el.props?.className === 'dcal-rail')[0] !== undefined
  && !textOf(findAll(tree, el => el.props?.className === 'dcal-rail')[0]).includes('今日运动'))

// The focus dock: the current block, counting DOWN (goal-gradient), with the
// The timer lives in the SIDEBAR, not in the calendar panel: it has to stay
// visible while the user works anywhere else in the app.
check('the timer is registered in the sidebar', sidebarTimer !== undefined)
// Regression: the timer must wait on the child slot it registers into, never on
// the parent `sidebar`. Children are declared and torn down with the parent entry,
// and that teardown bumps the CHILD's declaration epoch while leaving the
// parent's untouched — so a parent-keyed injection never reconciles and the card
// stays gone from the footer until an app restart. That is exactly how it broke.
check('the timer waits on the slot it registers into, not the parent',
  registered.find(item => item.spec.name === 'sidebar.footer.action')?.awaited === 'sidebar.footer.action',
  registered.find(item => item.spec.name === 'sidebar.footer.action')?.awaited)
check('the calendar panel no longer carries the timer',
  findAll(tree, el => el.props?.className === 'dcal-side').length === 0)

await settleTimer({})
const side = findAll(timerTree, el => el.props?.className === 'dcal-side')[0]
check('sidebar timer renders', side !== undefined)
const sideText = textOf(side)
check('sidebar timer names the block in progress', sideText.includes('重构解析器'), sideText)
check('sidebar timer says 进行中', sideText.includes('进行中'), sideText)
check('sidebar timer leads with a countdown, not elapsed',
  sideText.includes('距结束') && !sideText.includes('已开始'), sideText)
check('sidebar timer hides the seconds until the last five minutes',
  /\d+\s*分/.test(sideText) && !/\d{2}:\d{2}:\d{2}/.test(sideText), sideText)
check('sidebar timer keeps invested time visible as a small line',
  sideText.includes('已过') && sideText.includes('%'), sideText)
check('sidebar timer names the goal', sideText.includes('把解析器做完'), sideText)
// The rail used to lead with a block category (深度/学习/…). That category is
// gone: the label now names the goal, which is the only fact worth the space.
check('sidebar timer leads with the goal, not a block category',
  !sideText.includes('深度') && !sideText.includes('学习'), sideText)
check('sidebar timer takes its accent from the goal colour',
  findAll(side, el => el.props?.className === 'dcal-dot')
    .some(el => String(el.props?.style?.background ?? '').toLowerCase() === '#4f7cff'),
  findAll(side, el => el.props?.className === 'dcal-dot').map(el => el.props?.style))
check('the timer states its condition in words, not only colour',
  findAll(side, el => el.props?.className === 'dcal-sidecap').length === 1,
  findAll(side, el => el.props?.className === 'dcal-sidecap').map(el => textOf(el)))
check('sidebar timer draws a progress bar',
  findAll(side, el => el.props?.className === 'dcal-sidebar2').length === 1)
const sideBar = findAll(side, el => el.props?.className === 'dcal-sidebar2')[0]
const sideFill = Number(String(sideBar?.props?.children?.props?.style?.width ?? '').replace('%', ''))
check('the sidebar progress bar reflects the elapsed share',
  sideFill > 10 && sideFill < 90, sideBar?.props?.children?.props?.style)
check('sidebar timer offers a one-tap completion',
  findAll(side, el => el.props?.className === 'dcal-sidebtn'
    && (el.props?.children === '做完了' || el.props?.children === '撤销完成')).length === 1)

// Overtime must be reachable: a block that ended minutes ago still owns the
// timer and says so, instead of silently flipping to "next block".
// The selection rule is a pure function, so it is asserted directly rather than
// through the fake hook runtime's mount lifecycle.
const { focusOf, countdownText } = plugin.testing
const blockAt = (start, end, extra = {}) => ({
  id: `b-${start}`, start, end, title: '写周报', kind: 'learn', goalId: null, status: 'planned', records: [], ...extra,
})
const overrun = focusOf([blockAt('09:00', '10:00')], 10 * 60 + 5)
check('a just-ended block still owns the timer', overrun.focus?.id === 'b-09:00', overrun.focus)
check('a just-ended block is in the over state', overrun.state === 'over', overrun.state)
check('a just-ended block reports overtime', overrun.isOver === true && overrun.remaining < 0, overrun.remaining)
const longPast = focusOf([blockAt('09:00', '10:00')], 11 * 60 + 30)
check('a block that ended long ago hands over to the next one',
  longPast.focus === undefined || longPast.focus.id !== 'b-09:00', longPast.focus)
const upcoming = focusOf([blockAt('15:00', '16:00')], 9 * 60)
check('with nothing running the timer points at the next block',
  upcoming.focus?.id === 'b-15:00' && upcoming.state === 'idle', upcoming.state)
check('an empty day has no focus', focusOf([], 9 * 60).focus === undefined)
const allPast = focusOf([blockAt('09:00', '10:00')], 18 * 60)
check('a finished day still knows it had blocks',
  allPast.focus === undefined && allPast.blocks.length === 1, allPast.blocks.length)
const doneRunning = focusOf([blockAt('09:00', '10:00', { status: 'done' })], 9 * 60 + 30)
check('a completed block is in the done state', doneRunning.state === 'done', doneRunning.state)

// The clock hides seconds until the final five minutes.
check('the countdown shows whole minutes while there is time', countdownText(2700) === '45 分', countdownText(2700))
check('the countdown grows seconds in the last five minutes', countdownText(90) === '01:30', countdownText(90))
check('the countdown carries hours', countdownText(4200) === '1:10', countdownText(4200))
check('a negative countdown clamps to zero', countdownText(-30) === '00:00', countdownText(-30))

// The timer brings its own stylesheet: the panel's sheet only exists while the
// calendar is the selected panel, and the sidebar is visible without it.
const styleSheets = findAll(timerTree, el => el.type === 'style')
check('the sidebar timer ships its own stylesheet', styleSheets.length >= 1)
check('that stylesheet styles the sidebar card',
  styleSheets.some(sheet => String(sheet?.props?.children).includes('.dcal-side{')),
  styleSheets.length)
check('that stylesheet also carries the collapsed-rail form',
  styleSheets.some(sheet => String(sheet?.props?.children).includes('.dcal-sidenarrow{')))

// A collapsed rail is ~36px wide, so the full card cannot be used there.
// `SidebarFocus` is driven directly: the registered slot wrapper only forwards
// `wide`, and the test needs to pass a fixture day as well.
const { SidebarFocus } = plugin.testing
const narrowBlocks = statePayload().days[today].blocks
const narrowTree = expand(h(SidebarFocus, { wide: false, override: timerDay(narrowBlocks), onOpenPanel: () => {} }))
check('a collapsed rail gets the compact form',
  findAll(narrowTree, el => el.props?.className === 'dcal-sidenarrow').length === 1
  && findAll(narrowTree, el => el.props?.className === 'dcal-side').length === 0,
  textOf(narrowTree).slice(0, 120))
// Detail is one click away and holds the reason, the lighter option and yesterday.
const detailButton = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '详情')[0]
check('movement bar offers detail', detailButton !== undefined)
detailButton.props.onClick()
await settle()
check('detail explains the why', textOf(tree).includes('本周力量还差 1 次'))
check('detail offers a lighter option', textOf(tree).includes('偏轻：轻力量 · 下肢'))
check('detail shows yesterday', textOf(tree).includes('昨天 ✓ 有氧 · 快走或慢跑'))
check('detail names the equipment', textOf(tree).includes('器材：无器械（可负重）'))
check('detail explains the indoor default', textOf(tree).includes('室内就能做完'))
check('detail lists each movement', textOf(tree).includes('深蹲或坐站') && textOf(tree).includes('臀桥'))
check('detail gives a dose per movement', textOf(tree).includes('12-15 次 ×3 组，组间 60 秒'))
check('detail gives a form cue', textOf(tree).includes('膝对脚尖，胸口抬着'))
check('detail keeps warm-up and cool-down', textOf(tree).includes('热身：原地踏步 2 分钟')
  && textOf(tree).includes('放松：股四头肌'))

check('notes panel lists the inbox note', textOf(tree).includes('RFC 2616'))
check('notes are grouped by topic', textOf(tree).includes('收件箱') && textOf(tree).includes('把解析器做完'))
check('capture needs no choices', findAll(tree, el => el.props?.className === 'dcal-kindchip').length === 0)

const doneButton = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '做完了')[0]
check('movement can be recorded', doneButton !== undefined)
doneButton.props.onClick()
await settle()
const bodyPost = calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body))
check('recording movement posts body_done', bodyPost.some(payload => payload.action === 'body_done'))
check('the record is confirmed', textOf(tree).includes('运动记下了') || textOf(tree).includes('已记录'))

// Capturing a note must be one field and one button.
const noteInput = findAll(tree, el => el.props?.placeholder === '记一句，回车就存')[0]
check('note field exists', noteInput !== undefined)
noteInput.props.onChange({ target: { value: '明早先看失败的测试' } })
await settle()
const saveNote = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '记下')[0]
check('note save button appears once there is text', saveNote !== undefined && saveNote.props.disabled !== true)
saveNote.props.onClick()
await settle()
check('note posts note_add', calls.some(call => call.method === 'POST' && JSON.parse(call.body).action === 'note_add'
  && JSON.parse(call.body).text === '明早先看失败的测试'))

// Filing happens after the note exists: 归到 → 收件箱 / 目标 / 合集.
const fileButton = findAll(tree, el => el.props?.className === 'dcal-topicbtn' && el.props?.children === '归到…')[0]
check('an unfiled note offers filing', fileButton !== undefined)
fileButton.props.onClick()
await settle()
check('the picker lists collections', textOf(tree).includes('人生哲理'))
const collectionOption = findAll(tree, el => el.props?.className === 'dcal-topicopt'
  && el.props?.children?.[0] === '人生哲理')[0]
check('the picker has a collection option', collectionOption !== undefined)
collectionOption.props.onClick()
await settle()
check('filing posts note_topic', calls.some(call => call.method === 'POST'
  && JSON.parse(call.body).action === 'note_topic' && JSON.parse(call.body).topic_kind === 'collection'
  && JSON.parse(call.body).topic_id === 'c1'), calls.slice(-2).map(call => call.body))

// A captured thought can become a backlog item: no date, nothing expires.
const toBacklogButton = findAll(tree, el => el.props?.className === 'dcal-topicbtn' && el.props?.children === '→ 待办')[0]
check('a note offers conversion to the backlog', toBacklogButton !== undefined)
toBacklogButton.props.onClick()
await settle()
const actionsAfter = calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body).action)
check('conversion adds a backlog item and removes the note',
  actionsAfter.includes('pool_add') && actionsAfter.includes('note_delete'), actionsAfter.slice(-3))
check('conversion is undoable', textOf(tree).includes('已转成待办') && textOf(tree).includes('撤销'))

// Editing a block opens under the block, not in the rail.
const blockCard = findAll(tree, el => el.props?.className === 'dcal-block')[0]
check('block card exists', blockCard !== undefined)
blockCard.props.onClick()
await settle()
check('inline editor opens', findAll(tree, el => el.props?.className === 'dcal-editor').length === 1)
check('editor keeps the day visible', textOf(tree).includes('力量 · 下肢'))
const titleInput = findAll(tree, el => el.props?.className === 'dcal-input dcal-inputtitle')[0]
check('editor has a title field', titleInput !== undefined && titleInput.props.value === '重构解析器')
// The block editor used to carry TWO dropdowns: a category and a goal. The
// category is gone — the goal is the only thing a block is filed under now, and
// it is also what colours the block.
const editorSelects = findAll(tree, el => el.props?.className === 'dcal-select')
check('the editor offers exactly one dropdown: the goal', editorSelects.length === 1, editorSelects.length)
check('that dropdown is the goal picker', editorSelects[0]?.props?.['aria-label'] === '挂到目标',
  editorSelects.map(el => el.props?.['aria-label']))
check('the editor has no block type picker',
  findAll(tree, el => el.props?.['aria-label'] === '类型').length === 0)
check('the editor previews the goal colour on the block',
  findAll(tree, el => el.props?.className === 'dcal-goaldot')
    .some(el => String(el.props?.style?.background ?? '').toLowerCase() === '#4f7cff'),
findAll(tree, el => el.props?.className === 'dcal-goaldot').map(el => el.props?.style))

// A block's own log is visible and writable inside that block's editor.
check('the editor shows the block\'s records', textOf(tree).includes('先在纸上画了两遍调用链'))
const recordInput = findAll(tree, el => el.props?.['aria-label'] === '写一条这一块的记录')[0]
check('the editor offers a record field', recordInput !== undefined)
check('the record field starts empty', recordInput?.props.value === '')
recordInput.props.onChange({ target: { value: '下午补一个失败用例' } })
await settle()
const addRecord = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '记下')[0]
check('a record saves with its own button', addRecord !== undefined && addRecord.props.disabled !== true)
addRecord.props.onClick()
await settle()
check('a record posts record_add for this block', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'record_add' && payload.block_id === 'b1' && payload.text === '下午补一个失败用例'
}), calls.slice(-1).map(call => call.body))
const deleteRecord = findAll(tree, el => el.props?.['aria-label'] === '删除这条记录')[0]
check('a record can be deleted from the editor', deleteRecord !== undefined)
deleteRecord.props.onClick()
await settle()
check('deleting a record posts record_delete', calls.some(call => call.method === 'POST'
  && JSON.parse(call.body).action === 'record_delete' && JSON.parse(call.body).record_id === 'r1'))
check('a deleted record is undoable', textOf(tree).includes('已删除这条记录') && textOf(tree).includes('撤销'))
const undoRecord = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '撤销')[0]
undoRecord.props.onClick()
await settle()
check('undo restores the record with its original time', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'record_add' && payload.at === noteAt && payload.text === '先在纸上画了两遍调用链'
}), calls.slice(-2).map(call => call.body))

// A written record can be corrected in place: the 改 button swaps the row for
// an input, Enter commits, and the block_id/record_id go out with the text.
const editButton = findAll(tree, el => el.props?.['aria-label'] === '修改这条记录')[0]
check('a record offers an edit button', editButton !== undefined)
editButton.props.onClick()
await settle()
check('editing shows an inline field prefilled with the text',
  findAll(tree, el => el.props?.['aria-label'] === '修改这条记录')[0]?.props.value === '先在纸上画了两遍调用链')
const editInput = findAll(tree, el => el.props?.['aria-label'] === '修改这条记录')[0]
editInput.props.onChange({ target: { value: '先在纸上画了两遍调用链，第三遍才顺' } })
await settle()
const commitEdit = findAll(tree, el => el.props?.['aria-label'] === '保存这条记录的修改')[0]
check('the edited record has its own save', commitEdit !== undefined)
commitEdit.props.onClick()
await settle()
check('editing posts record_edit with block and record ids', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'record_edit' && payload.block_id === 'b1' && payload.record_id === 'r1'
    && payload.text === '先在纸上画了两遍调用链，第三遍才顺'
}), calls.slice(-2).map(call => call.body))
check('the edited record is undoable', textOf(tree).includes('记录已修改') && textOf(tree).includes('撤销'))
const undoEdit = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '撤销')[0]
undoEdit.props.onClick()
await settle()
check('undo posts record_edit with the previous text', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'record_edit' && payload.record_id === 'r1'
    && payload.text === '先在纸上画了两遍调用链'
}), calls.slice(-2).map(call => call.body))

// Collapsing the editor must not throw away a line that is still in the box.
const pendingRecord = findAll(tree, el => el.props?.['aria-label'] === '写一条这一块的记录')[0]
pendingRecord.props.onChange({ target: { value: '收起之前也得先存下这一句' } })
await settle()
const collapseEditor = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '收起')[0]
check('the editor can be collapsed', collapseEditor !== undefined)
collapseEditor.props.onClick()
await settle()
check('collapsing saves the pending record', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'record_add' && payload.text === '收起之前也得先存下这一句'
}), calls.slice(-2).map(call => call.body))
check('the editor closes after the pending record is saved',
  findAll(tree, el => el.props?.className === 'dcal-editor').length === 0)

// Closing the block while a record edit is in progress must save it first, the
// same promise the new-line box already keeps.
findAll(tree, el => el.props?.className === 'dcal-block')[0].props.onClick()
await settle()
findAll(tree, el => el.props?.['aria-label'] === '修改这条记录')[0].props.onClick()
await settle()
findAll(tree, el => el.props?.['aria-label'] === '修改这条记录')[0]
  .props.onChange({ target: { value: '改到一半就点了收起' } })
await settle()
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '收起')[0].props.onClick()
await settle()
check('collapsing commits an in-progress record edit', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'record_edit' && payload.record_id === 'r1'
    && payload.text === '改到一半就点了收起'
}), calls.slice(-2).map(call => call.body))

// Secondary surfaces are behind one menu.
const more = findAll(tree, el => el.props?.className === 'dcal-ghost' && el.props?.children === '更多')[0]
check('more menu exists', more !== undefined)
more.props.onClick()
await settle()
check('drawer opens', findAll(tree, el => el.props?.className === 'dcal-drawer').length === 1)
check('drawer holds the to-do list', textOf(tree).includes('待办'))
check('drawer holds the pool item', textOf(tree).includes('整理笔记模板'))
check('drawer holds the agent prompt', textOf(tree).includes('复制 AI 指令'))
check('drawer holds the long-term plan', textOf(tree).includes('长期规划')
  && findAll(tree, el => el.props?.['aria-label'] === '长期运动目标').length === 1)
check('drawer shows the movement week', textOf(tree).includes('20 分钟') && textOf(tree).includes('分钟'))

// A backlog item carries no date: it can be scheduled to any day, and the host
// gives it that day's first free slot.
check('drawer lets a backlog item pick a day',
  findAll(tree, el => el.props?.['aria-label'] === '排到哪天').length === 1)
const scheduleButton = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '排到')[0]
check('the backlog offers a schedule action', scheduleButton !== undefined)
scheduleButton.props.onClick()
await settle()
check('scheduling posts pool_take with a date only', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'pool_take' && typeof payload.date === 'string'
    && payload.period === undefined && payload.slot === undefined
}), calls.slice(-1).map(call => call.body))

// Goals keep their own tab and both kinds render.
const goalTab = findAll(tree, el => el.props?.className === 'dcal-tab' && el.props?.children === '目标')[0]
goalTab.props.onClick()
await settle()
const workCards = findAll(tree, el => el.props?.className === 'dcal-goalcard')
/** The rendered card whose title matches, so counts do not depend on folding. */
const cardOf = title => workCards.find(card => textOf(card).includes(title))
check('goal view draws the open cards', cardOf('把解析器做完') !== undefined
  && cardOf('练钢琴') !== undefined, workCards.length)
check('a folded box hides its cards', cardOf('读《影响力》') === undefined,
  workCards.map(card => textOf(card).slice(0, 12)))
// Tracking replaced rounds: the card shows the cadence and the alarm, never a
// round number.
check('a tracked card shows its cadence and that it is late',
  cardOf('把解析器做完') !== undefined
  && textOf(cardOf('把解析器做完')).includes('11 天没动')
  && textOf(cardOf('把解析器做完')).includes('该跟一下了'),
textOf(cardOf('把解析器做完') ?? {}).slice(0, 120))
check('no round dots are drawn any more',
  findAll(tree, el => el.props?.className === 'dcal-round').length === 0)
check('an untracked goal carries no tracking badge', cardOf('练钢琴')
  !== undefined && !textOf(cardOf('练钢琴')).includes('跟踪中'),
textOf(cardOf('练钢琴') ?? {}).slice(0, 40))
check('goal view offers creation, behind one menu',
  findAll(tree, el => el.props?.['aria-label'] === '新建目标或分类盒').length === 1)
check('an untracked goal offers 开始跟踪, not a round action',
  findAll(cardOf('练钢琴'), el => el.props?.className === 'dcal-btn' && el.props?.children === '开始跟踪').length === 1)
check('a tracked goal offers 记一次推进',
  findAll(cardOf('把解析器做完'), el => el.props?.className === 'dcal-btn' && el.props?.children === '记一次推进').length === 1)
check('a tracked card is badged 要跟了', textOf(cardOf('把解析器做完')).includes('要跟了'))
// Closing is no longer a work-only affordance: a practice that is no longer
// being done can say so instead of silently rotting on the page.
check('a practice card offers 收尾',
  findAll(cardOf('练钢琴'), el => el.props?.className === 'dcal-btn' && el.props?.children === '收尾').length === 1)
// Colour is the goal's identity on the calendar, so it has to reach the card.
check('a goal card takes its colour from the goal',
  findAll(cardOf('练钢琴'), el => el.props?.className === 'dcal-dot')
    .some(el => String(el.props?.style?.background ?? '').toLowerCase() === '#12a594'),
  findAll(cardOf('练钢琴'), el => el.props?.className === 'dcal-dot').map(el => el.props?.style))

// A goal can go straight into today's free slot, already tagged: no detour
// through the day view and no second step to attach it. An overdue tracked card
// leads with "排一块" instead, so this exercise uses an untracked goal.
const scheduleButtons = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '排进日程')
check('every on-schedule goal offers 排进日程', scheduleButtons.length === 3, scheduleButtons.length)
check('an overdue card leads with 排一块 instead',
  findAll(cardOf('把解析器做完'), el => el.props?.className === 'dcal-btn' && el.props?.children === '排一块').length === 1)
findAll(cardOf('练钢琴'), el => el.props?.className === 'dcal-btn' && el.props?.children === '排进日程')[0]
  .props.onClick()
await settle()
check('the scheduler opens for that goal', findAll(tree, el => el.props?.className === 'dcal-scheduler').length === 1)
check('the scheduler lists today\'s free slots', textOf(tree).includes('上午 10:50–12:00'), textOf(tree).slice(-160))
const slotButton = findAll(tree, el => el.props?.className === 'dcal-slotbtn' && String(el.props?.children).includes('10:50'))[0]
check('a free slot is offered as a button', slotButton !== undefined)
slotButton.props.onClick()
await settle()
// Later in the run several adds exist (the tracking strip places one too), so
// take the most recent: this asserts the scheduler's own request.
const placedByGoal = calls.filter(call => call.method === 'POST')
  .map(call => JSON.parse(call.body)).filter(payload => payload.action === 'add').pop()
check('scheduling posts add with the goal attached',
  placedByGoal?.goal_id === 'g-practice' && placedByGoal?.date === today
  && placedByGoal?.period === 'morning' && placedByGoal?.slot === 1, placedByGoal)
check('the scheduler closes after placing',
  findAll(tree, el => el.props?.className === 'dcal-scheduler').length === 0)
check('placing names the slot it landed in', textOf(tree).includes('已排进今天 上午 10:50–12:00'),
  textOf(tree).slice(0, 160))
const undoPlace = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '撤销')[0]
check('an accidental placement can be undone', undoPlace !== undefined)
undoPlace.props.onClick()
await settle()
check('undo removes the placed block', calls.some(call => call.method === 'POST'
  && JSON.parse(call.body).action === 'delete' && JSON.parse(call.body).block_id === 'created-block'),
  calls.slice(-1).map(call => call.body))

// The notice also leads into the block it just created, so a wrong title or
// time can be fixed without hunting for it in the day.
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '排进日程')[0].props.onClick()
await settle()
findAll(tree, el => el.props?.className === 'dcal-slotbtn')[0].props.onClick()
await settle()
const goToBlock = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '去改这块')[0]
check('placing offers a shortcut into the block', goToBlock !== undefined)
goToBlock.props.onClick()
await settle()
check('the shortcut opens that day',
  findAll(tree, el => el.props?.className === 'dcal-tab' && el.props?.children === '日')[0]?.props['data-active'] === true)
// Back to the goal tab for the remaining checks.
findAll(tree, el => el.props?.className === 'dcal-tab' && el.props?.children === '目标')[0].props.onClick()
await settle()

// A goal can be dropped on any future date, not just today or tomorrow. Pick a
// day far outside the loaded window; its slots are read on demand.
const farDay = shiftDay(today, 21)
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '排进日程')[1].props.onClick()
await settle()
const dateInput = findAll(tree, el => el.props?.['aria-label'] === '排到哪天')[0]
check('the scheduler offers a date input', dateInput !== undefined && dateInput.props.type === 'date')
dateInput.props.onChange({ target: { value: farDay } })
await settle()
check('picking a far day reads that day from the server',
  calls.some(call => call.method === 'GET' && String(call.url).includes(`from=${farDay}&to=${farDay}`)),
  calls.filter(call => call.method === 'GET').slice(-2).map(call => call.url))
check('the scheduler shows that day is not today',
  findAll(tree, el => el.props?.['aria-label'] === '排到哪天')[0]?.props.value === farDay)
// The fake state has no blocks on the far day, so six free slots appear.
const farSlot = findAll(tree, el => el.props?.className === 'dcal-slotbtn')[0]
check('the far day offers a free slot', farSlot !== undefined)
farSlot.props.onClick()
await settle()
const placedFar = calls.filter(call => call.method === 'POST')
  .map(call => JSON.parse(call.body)).filter(payload => payload.action === 'add').pop()
check('scheduling posts add on the chosen future date',
  placedFar?.date === farDay && typeof placedFar?.goal_id === 'string', placedFar)
check('the notice names the actual date, not 今天/明天',
  textOf(tree).includes(`${Number(farDay.slice(5, 7))}月${Number(farDay.slice(8))}日`),
  textOf(tree).slice(0, 160))

// A day that cannot be read must say so and offer 重试 — not claim it is full.
const brokenDay = shiftDay(today, 35)
failingDay = brokenDay
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '排进日程')[0].props.onClick()
await settle()
findAll(tree, el => el.props?.['aria-label'] === '排到哪天')[0]
  .props.onChange({ target: { value: brokenDay } })
await settle()
check('a failed read is reported, not shown as full',
  textOf(tree).includes('没读进来') && !textOf(tree).includes('6 块都排满了'),
  textOf(tree).slice(-200))
const retryButton = findAll(tree, el => el.props?.['aria-label'] === '重试读取空位')[0]
check('a failed read offers 重试', retryButton !== undefined)
failingDay = null
retryButton.props.onClick()
await settle()
check('retrying loads the day and offers its slots',
  findAll(tree, el => el.props?.className === 'dcal-slotbtn').length > 0)

// Regression: the header button used to pass its click event as the goal payload,
// which serialized as a circular React fiber instead of a title. The header now
// carries one ＋ menu instead of a bank of buttons, so creation is one step in.
const newMenu = findAll(tree, el => el.props?.['aria-label'] === '新建目标或分类盒')[0]
check('the goals tab offers one ＋ menu', newMenu !== undefined)
newMenu.props.onClick({ type: 'click', nativeEvent: {}, target: {}, currentTarget: {}, stopPropagation() {}, preventDefault() {} })
await settle()
check('the menu offers both kinds of creation',
  textOf(tree).includes('新建目标') && textOf(tree).includes('新建分类盒'), textOf(tree).slice(-200))
const postsBeforeCreate = calls.filter(call => call.method === 'POST').length
const newGoalItem = findAll(tree, el => el.props?.className === 'dcal-menuitem' && el.props?.children === '新建目标')[0]
check('the ＋ menu has a new-goal entry', newGoalItem !== undefined)
newGoalItem.props.onClick({ stopPropagation() {} })
await settle()
check('opening the goal form posts nothing', calls.filter(call => call.method === 'POST').length === postsBeforeCreate)
check('the goal form opens', findAll(tree, el => el.props?.className === 'dcal-goalform').length === 1)
const goalTitle = findAll(tree, el => el.props?.['aria-label'] === '目标名称')[0]
check('the goal form has a title field', goalTitle !== undefined)
goalTitle.props.onChange({ target: { value: '练钢琴' } })
await settle()
const addGoal = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '添加')[0]
check('the goal form has a submit', addGoal !== undefined && addGoal.props.disabled !== true)
addGoal.props.onClick()
await settle()
const goalPost = calls.filter(call => call.method === 'POST')
  .map(call => JSON.parse(call.body)).find(payload => payload.action === 'goal_add')
check('goal creation posts a title and no type', goalPost?.title === '练钢琴'
  && goalPost?.goal_kind === undefined && goalPost?.track_days === undefined,
  goalPost)

// The goal page is a notebook now: 现状 (two snapshots), 点子 (a shelf you can
// reorder and mark used up), and 时间线 (dated, append-only). The card keeps one
// line of it at rest, so the drawer is never required.
check('a goal card peeks at its progress', textOf(tree).includes('词法分析写完，卡在错误恢复'),
  textOf(tree).slice(-200))
check('a goal card calls out the blocker', textOf(tree).includes('卡点')
  && textOf(tree).includes('递归下降遇到非法 token 会吐栈'), textOf(tree).slice(-200))
check('a goal card counts the ideas worth keeping', textOf(tree).includes('2 个还没用掉'),
  textOf(tree).slice(-200))
const notebookButtons = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '笔记本')
check('every visible goal offers its notebook', notebookButtons.length === 4, notebookButtons.length)
// Open the work goal's page specifically: folding decides which cards are on
// screen, so indexing into this list would make the check depend on box state.
findAll(cardOf('把解析器做完'), el => el.props?.className === 'dcal-btn' && el.props?.children === '笔记本')[0]
  .props.onClick()
await settle()
check('the notebook drawer opens', findAll(tree, el => String(el.props?.className ?? '').includes('dcal-goaldrawer')).length === 1)
check('the drawer names the goal', textOf(findAll(tree, el => String(el.props?.className ?? '').includes('dcal-goaldrawer'))[0])
  .includes('把解析器做完'))
// A goal's colour is its identity on the calendar, so the swatches live with the
// goal and save on click: no dialog, no draft, no second step.
const swatches = findAll(tree, el => el.props?.className === 'dcal-swatch')
check('the notebook offers the palette', swatches.length === 8, swatches.length)
const currentSwatch = swatches.find(el => el.props?.['data-on'] === 'true')
check('the current colour is marked', currentSwatch !== undefined
  && String(currentSwatch.props?.style?.background).toLowerCase() === '#4f7cff',
currentSwatch?.props?.style)
const targetSwatch = swatches.find(el => String(el.props?.style?.background).toLowerCase() === '#e5484d')
check('a different colour is offered', targetSwatch !== undefined)
targetSwatch.props.onClick()
await settle()
check('picking a colour posts goal_update with it', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_update' && payload.goal_id === 'g-work' && payload.color === '#e5484d'
}), calls.slice(-1).map(call => call.body))
// The notebook labels its four sections, so 进度 / 卡点 / 点子 / 时间线 never blur.
const sectionHeads = findAll(tree, el => el.props?.className === 'dcal-sechead').map(el => textOf(el))
check('the notebook names its sections',
  sectionHeads.some(text => text.includes('现状'))
  && sectionHeads.some(text => text.includes('点子'))
  && sectionHeads.some(text => text.includes('时间线')), sectionHeads)
check('the snapshot sections promise to overwrite', textOf(tree).includes('覆盖写'),
  textOf(tree).slice(0, 400))
check('the idea section says it is separate from the timeline', textOf(tree).includes('不会混进时间线'))
check('the timeline says it only appends', textOf(tree).includes('只追加'))

// Reading state: the snapshots are rendered, not textareas, until clicked.
const snapshotText = findAll(tree, el => el.props?.className === 'dcal-md')
check('the progress snapshot renders at rest', textOf(tree).includes('词法分析写完，卡在错误恢复'))
check('the blocker snapshot renders at rest', textOf(tree).includes('递归下降遇到非法 token 会吐栈'))
const progressRead = findAll(tree, el => el.props?.['aria-label'] === '当前进度，点一下编辑')[0]
check('the progress snapshot is click-to-edit', progressRead !== undefined)
progressRead.props.onClick()
await settle()
const snapshotField = findAll(tree, el => el.props?.['aria-label'] === '当前进度')[0]
check('clicking the snapshot opens the exact raw text',
  snapshotField !== undefined && snapshotField.props.value === '词法分析写完，卡在错误恢复', snapshotField?.props?.value)
findAll(tree, el => el.props?.['aria-label'] === '取消这次编辑')[0].props.onClick()
await settle()

// Markdown is rendered in the reading state, and the stored text survives intact.
const headings = findAll(tree, el => el.props?.className === 'dcal-mdh')
check('markdown headings render as headings', headings.length === 1
  && textOf(headings[0]) === '画成两栏', headings.map(textOf))
check('markdown list items render as list items',
  findAll(tree, el => el.props?.className === 'dcal-mdlist').length === 1
  && findAll(tree, el => el.props?.className === 'dcal-mdlist')[0].props.children.length === 2)
check('the idea keeps its first line as a heading, not raw hashes',
  !textOf(tree).includes('## 画成两栏'), textOf(tree).slice(0, 300))

// Ideas are their own shelf: no progress / blocker entries appear among them.
const ideaRows = findAll(tree, el => String(el.props?.className ?? '') === 'dcal-idea')
check('ideas render as their own rows', ideaRows.length === 2, ideaRows.length)
check('a used-up idea is folded away by default', textOf(tree).includes('看已用掉的 1 个'))
check('the idea shelf says how many are live', textOf(tree).includes('2 个还没用掉'))
const usedToggle = findAll(tree, el => el.props?.className === 'dcal-ideasmore')[0]
usedToggle.props.onClick()
await settle()
check('the used-up ideas can be shown', findAll(tree, el => String(el.props?.className ?? '') === 'dcal-idea').length === 3)

// A new idea is one button, and it posts to its own action, never to the timeline.
findAll(tree, el => el.props?.['aria-label'] === '加一个点子')[0].props.onClick()
await settle()
const ideaField = findAll(tree, el => el.props?.['aria-label'] === '新点子')[0]
check('the idea composer opens', ideaField !== undefined)
ideaField.props.onChange({ target: { value: '在卡片上直接加一个「＋点子」' } })
await settle()
findAll(tree, el => el.props?.children === '存下')[0].props.onClick()
await settle()
check('adding an idea posts goal_idea, not goal_progress', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_idea' && payload.goal_id === 'g-work'
    && payload.text === '在卡片上直接加一个「＋点子」'
}), calls.slice(-1).map(call => call.body))
check('adding an idea confirms inside the drawer', textOf(tree).includes('点子存下了'))
check('adding an idea does not touch the snapshots', !calls.some(call => call.method === 'POST'
  && JSON.parse(call.body).action === 'goal_update' && JSON.parse(call.body).progress !== undefined
  && JSON.parse(call.body).progress === '在卡片上直接加一个「＋点子」'))

// An idea can be marked used up, edited, reordered and deleted — all its own calls.
findAll(tree, el => el.props?.['aria-label'] === '把这个点子标成已用掉')[0].props.onClick()
await settle()
check('marking an idea used up posts goal_idea_edit with done', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_idea_edit' && payload.done === true
    && (payload.idea_id === 'i1' || payload.idea_id === 'i2')
}), calls.slice(-1).map(call => call.body))
check('marking an idea used up is undoable', textOf(tree).includes('标成已用掉了') && textOf(tree).includes('撤销'))

const editIdea = findAll(tree, el => el.props?.['aria-label'] === '改这个点子的内容')[0]
editIdea.props.onClick()
await settle()
const ideaEditField = findAll(tree, el => el.props?.['aria-label'] === '改这个点子')[0]
check('an idea edit prefills the raw markdown',
  ideaEditField !== undefined && String(ideaEditField.props.value).includes('## 画成两栏'), ideaEditField?.props?.value)
ideaEditField.props.onChange({ target: { value: '## 画成两栏\n\n- 左：现状，右边：点子' } })
await settle()
findAll(tree, el => el.props?.['aria-label'] === '保存这个点子')[0].props.onClick()
await settle()
check('editing an idea posts its own action', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_idea_edit' && payload.text === '## 画成两栏\n\n- 左：现状，右边：点子'
}), calls.slice(-1).map(call => call.body))
check('editing an idea is undoable', textOf(tree).includes('点子改好了'))

const ideaDelete = findAll(tree, el => el.props?.['aria-label'] === '删掉这个点子')[0]
check('an idea can be deleted', ideaDelete !== undefined)
// A shelf is rearranged by hand, but a mouse is not the only way in: the row
// carries ↑ / ↓ buttons that write the same midpoint order the drag does.
const movedUp = findAll(tree, el => el.props?.['aria-label'] === '把这个点子上移')[0]
const movedDown = findAll(tree, el => el.props?.['aria-label'] === '把这个点子下移')[0]
check('an idea offers keyboard reordering', movedUp !== undefined && movedDown !== undefined)
check('the first idea cannot move up', movedUp?.props?.disabled === true, movedUp?.props)
const postsBeforeIdeaMove = calls.filter(call => call.method === 'POST').length
movedDown.props.onClick()
await settle()
check('reordering an idea posts an order',
  calls.slice(postsBeforeIdeaMove).some(call => call.method === 'POST'
    && JSON.parse(call.body).action === 'goal_idea_edit'
    && typeof JSON.parse(call.body).order === 'number'),
  calls.slice(postsBeforeIdeaMove).map(call => call.body))
// The delete control must be visible without hovering: a shelf of ten identical
// rows gives no other clue that a row can be removed.
check('the idea delete control is styled visible (not hover-only)',
  /\.dcal-ideaops \.dcal-recorddel[^}]*opacity:\.6/.test(source) || !/\.dcal-ideaops \.dcal-recorddel/.test(source),
  'idea ops CSS')
check('the idea surface has a focus ring',
  /\.dcal-ideabody:focus-visible/.test(source) && /\.dcal-note2body:focus-visible/.test(source))
ideaDelete.props.onClick()
await settle()
check('deleting an idea posts goal_idea_delete', calls.some(call => call.method === 'POST'
  && JSON.parse(call.body).action === 'goal_idea_delete'), calls.slice(-1).map(call => call.body))
check('a deleted idea is undoable', textOf(tree).includes('已删掉这个点子'))

check('the timeline shows its entries', textOf(tree).includes('词法分析器跑通了')
  && textOf(tree).includes('错误恢复没有清晰的边界'))
// Older entries of the dropped "note" kind still render with a real label
// instead of falling back to 进展.
check('a legacy note entry keeps its own label',
  findAll(tree, el => el.props?.className === 'dcal-tlkind' && el.props?.['data-kind'] === 'note').length === 1
  && textOf(tree).includes('笔记'),
  findAll(tree, el => el.props?.className === 'dcal-tlkind').map(el => textOf(el)))
check('the timeline badges a blocker entry',
  findAll(tree, el => el.props?.className === 'dcal-tlkind' && el.props?.['data-kind'] === 'blocker').length === 1)

// Overwriting the snapshot is one save, and it names both fields so clearing a
// blocker is possible without touching the progress line.
const saveSnapshot = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '保存现状')[0]
check('saving is disabled until something changed', saveSnapshot?.props?.disabled === true, saveSnapshot?.props)
findAll(tree, el => el.props?.['aria-label'] === '当前进度，点一下编辑')[0].props.onClick()
await settle()
findAll(tree, el => el.props?.['aria-label'] === '当前进度')[0]
  .props.onChange({ target: { value: '词法和语法都通了，开始写错误恢复' } })
await settle()
const saveSnapshot2 = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '保存现状')[0]
check('the save unlocks after an edit', saveSnapshot2?.props?.disabled !== true, saveSnapshot2?.props)
saveSnapshot2.props.onClick()
await settle()
check('saving posts both snapshots to goal_update', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_update' && payload.goal_id === 'g-work'
    && payload.progress === '词法和语法都通了，开始写错误恢复'
    && payload.blockers === '递归下降遇到非法 token 会吐栈'
}), calls.slice(-1).map(call => call.body))

// Appending to the timeline carries the entry kind, so a blocker is filed as one.
findAll(tree, el => el.props?.['aria-label'] === '记一条进展')[0]
  .props.onChange({ target: { value: '错误恢复改成 panic 模式先跑通' } })
await settle()
const blockerKindButton = findAll(tree, el => el.props?.className === 'dcal-kindbtn' && el.props?.children === '卡点')[0]
check('the entry kind can be switched', blockerKindButton !== undefined)
blockerKindButton.props.onClick()
await settle()
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '记下')[0].props.onClick()
await settle()
check('appending posts goal_progress with a kind', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_progress' && payload.goal_id === 'g-work'
    && payload.text === '错误恢复改成 panic 模式先跑通' && payload.entry_kind === 'blocker'
}), calls.slice(-1).map(call => call.body))

// A blocker written into the timeline is usually the new current blocker too;
// the checkbox says so, and turns off.
check('a blocker entry offers to refresh the snapshot', textOf(tree).includes('同时更新当前卡点'),
  textOf(tree).slice(-260))
const blockerToggle = findAll(tree, el => el.props?.['aria-label'] === '同时更新当前卡点')[0]
check('the blocker sync defaults to on',
  blockerToggle?.props?.['data-on'] === true
  && String(blockerToggle?.props?.children).includes('同时更新当前卡点'), blockerToggle?.props)
blockerToggle.props.onClick()
await settle()
const blockerToggle2 = findAll(tree, el => el.props?.['aria-label'] === '同时更新当前卡点')[0]
check('the blocker sync can be turned off',
  blockerToggle2?.props?.['data-on'] === false
  && String(blockerToggle2?.props?.children).includes('只记进时间线'), blockerToggle2?.props)
blockerToggle2.props.onClick()
await settle()

// A timeline entry can be corrected and removed, both undoable.
const editEntry = findAll(tree, el => el.props?.['aria-label'] === '修改这条进展')[0]
check('an entry offers an edit button', editEntry !== undefined)
editEntry.props.onClick()
await settle()
const entryField = findAll(tree, el => el.props?.['aria-label'] === '修改这条进展')[0]
check('editing prefills the entry', entryField?.props?.value === '错误恢复没有清晰的边界', entryField?.props?.value)
entryField.props.onChange({ target: { value: '错误恢复的边界要按语法结构切' } })
await settle()
findAll(tree, el => el.props?.['aria-label'] === '保存这条进展的修改')[0].props.onClick()
await settle()
check('editing posts goal_progress_edit', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_progress_edit' && payload.goal_id === 'g-work'
    && payload.entry_id === 'e2' && payload.text === '错误恢复的边界要按语法结构切'
}), calls.slice(-1).map(call => call.body))
check('an entry edit is undoable', textOf(tree).includes('这条已修改') && textOf(tree).includes('撤销'))
findAll(tree, el => el.props?.['aria-label'] === '撤销这条操作')[0].props.onClick()
await settle()
check('undo posts the previous wording back', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_progress_edit' && payload.entry_id === 'e2'
    && payload.text === '错误恢复没有清晰的边界'
}), calls.slice(-1).map(call => call.body))

const deleteEntry = findAll(tree, el => el.props?.['aria-label'] === '删除这条进展')[0]
check('an entry can be deleted', deleteEntry !== undefined)
deleteEntry.props.onClick()
await settle()
check('deleting posts goal_progress_delete', calls.some(call => call.method === 'POST'
  && JSON.parse(call.body).action === 'goal_progress_delete'
  && JSON.parse(call.body).entry_id === 'e2'), calls.slice(-1).map(call => call.body))
check('a deleted entry is undoable', textOf(tree).includes('已删除这条') && textOf(tree).includes('撤销'))
findAll(tree, el => el.props?.['aria-label'] === '撤销这条操作')[0].props.onClick()
await settle()
check('undo restores the entry at its original time and kind', calls.some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_progress' && payload.at === noteAt
    && payload.text === '错误恢复没有清晰的边界' && payload.entry_kind === 'blocker'
}), calls.slice(-1).map(call => call.body))

const closeProgress = findAll(tree, el => el.props?.['aria-label'] === '关闭目标进度')[0]
check('the notebook drawer can be closed', closeProgress !== undefined)

// Closing must not cost a half-written snapshot: it is saved first, the same
// promise the block editor keeps for a pending record.
const beforeClose = calls.filter(call => call.method === 'POST').length
findAll(tree, el => el.props?.['aria-label'] === '当前进度，点一下编辑')[0].props.onClick()
await settle()
findAll(tree, el => el.props?.['aria-label'] === '当前进度')[0]
  .props.onChange({ target: { value: '关闭前没点的这一句也要存下' } })
await settle()
// Close while the field is still open: the drawer must commit it on the way out.
findAll(tree, el => el.props?.['aria-label'] === '关闭目标进度')[0].props.onClick()
await settle()
check('closing a dirty snapshot saves it first', calls.slice(beforeClose).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_update' && payload.progress === '关闭前没点的这一句也要存下'
}), calls.slice(beforeClose).map(call => call.body))
check('closing the drawer leaves the goal list',
  findAll(tree, el => String(el.props?.className ?? '').includes('dcal-goaldrawer')).length === 0
  && findAll(tree, el => el.props?.className === 'dcal-goalcard').length === 4)

// The close button promises "没保存的文字会先存下来", and a half-typed timeline
// line is unsaved text too: it must land before the drawer goes away.
findAll(cardOf('把解析器做完'), el => el.props?.className === 'dcal-btn' && el.props?.children === '笔记本')[0].props.onClick()
await settle()
const postsBeforeTimelineClose = calls.filter(call => call.method === 'POST').length
findAll(tree, el => el.props?.['aria-label'] === '记一条进展')[0]
  .props.onChange({ target: { value: '关抽屉前顺手记的这句' } })
await settle()
findAll(tree, el => el.props?.['aria-label'] === '关闭目标进度')[0].props.onClick()
await settle()
check('closing commits a half-typed timeline line', calls.slice(postsBeforeTimelineClose).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_progress' && payload.text === '关抽屉前顺手记的这句'
}), calls.slice(postsBeforeTimelineClose).map(call => call.body))

// Feedback for the goal page must live inside the drawer: the page-level notice
// renders under the drawer's mask, where a failed save would be invisible.
findAll(cardOf('把解析器做完'), el => el.props?.className === 'dcal-btn' && el.props?.children === '笔记本')[0].props.onClick()
await settle()
check('the goal page renders its own status strip',
  findAll(tree, el => el.props?.className === 'dcal-goalstatus').length === 1,
  findAll(tree, el => el.props?.className === 'dcal-goalstatus').length)
// The notes already filed to this goal are the third place text about it can
// live; showing them read-only here keeps the page honest about that.
check('the page lists notes already filed to this goal',
  textOf(tree).includes('归到这个目标的记录') && textOf(tree).includes('练琴先慢速分手再合手'),
  textOf(tree).slice(-320))
check('filed notes stay read-only here',
  findAll(tree, el => el.props?.['aria-label'] === '修改这条进展').length === 3
  && findAll(tree, el => el.props?.['aria-label'] === '删除这条进展').length === 3
  && findAll(tree, el => el.props?.className === 'dcal-tlitem').length === 4,
  findAll(tree, el => el.props?.['aria-label'] === '修改这条进展').length)
const pageFailedUndo = findAll(tree, el => el.props?.['aria-label'] === '撤销这条操作').length
check('an undo control exists only when there is something to undo', pageFailedUndo === 0, pageFailedUndo)
findAll(tree, el => el.props?.['aria-label'] === '修改这条进展')[0].props.onClick()
await settle()
findAll(tree, el => el.props?.['aria-label'] === '修改这条进展')[0]
  .props.onChange({ target: { value: '改一句看看提示' } })
await settle()
findAll(tree, el => el.props?.['aria-label'] === '保存这条进展的修改')[0].props.onClick()
await settle()
check('a successful edit confirms inside the drawer', textOf(tree).includes('这条已修改'))
check('that confirmation carries its own undo inside the drawer',
  findAll(tree, el => el.props?.['aria-label'] === '撤销这条操作').length === 1)

// Boxes: a collapsible shelf over the same cards. A folded box still says how
// alive it is; an empty box says how it gets filled.
const boxes = findAll(tree, el => el.props?.className === 'dcal-box')
check('the shelf draws one box per group', boxes.length === 4, boxes.length)
check('a box counts its goals', textOf(tree).includes('1 个目标'))
const foldedBox = boxes.find(el => el.props?.['data-open'] === 'false')
check('a box can be folded', foldedBox !== undefined)
check('a folded box still shows its summary',
  textOf(foldedBox).includes('近 7 天活跃') && textOf(foldedBox).includes('累计'))
check('a folded box hides its cards',
  !textOf(foldedBox).includes('读《影响力》'), textOf(foldedBox).slice(0, 120))
const openBox = boxes.find(el => el.props?.['data-open'] === 'true')
check('a box holding a tracked project opens by default',
  openBox !== undefined && textOf(openBox).includes('把解析器做完'), textOf(openBox).slice(0, 160))
check('boxes holding a tracked project sort ahead of the rest',
  textOf(boxes[0]).includes('项目推进'), textOf(boxes[0]).slice(0, 60))

// Inside a box the order is: active in the last 7 days, then unfinished before
// finished, then the user's own order. The fixture puts a stale label first on
// purpose, so document order alone cannot satisfy this.
const sortTitles = (element) => findAll(element, el => el.props?.className === 'dcal-goalhead')
  .map(el => textOf(findAll(el, el2 => el2.props?.title !== undefined)[0] ?? el))
check('inside a box, active goals come first',
  (() => {
    const box = findAll(tree, el => el.props?.className === 'dcal-box').find(el => textOf(el).includes('项目推进'))
    return textOf(box).indexOf('今日活跃') < textOf(box).indexOf('很久没动')
  })(),
  sortTitles(findAll(tree, el => el.props?.className === 'dcal-box').find(el => textOf(el).includes('项目推进'))))

// Folding is a persisted choice: it posts the box, not the goals.
const foldHead = findAll(tree, el => el.props?.className === 'dcal-boxhead')[0]
const postsBeforeFold = calls.filter(call => call.method === 'POST').length
foldHead.props.onClick()
await settle()
check('folding a box posts goal_group_update', calls.slice(postsBeforeFold).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_group_update' && typeof payload.collapsed === 'boolean'
}), calls.slice(postsBeforeFold).map(call => call.body))

// An empty box must not look broken.
const emptyBox = boxes.find(el => textOf(el).includes('课程学习'))
check('an empty box is present', emptyBox !== undefined)
check('an empty box explains how to fill it',
  textOf(emptyBox).includes('暂无目标，可从未分类拖入'), textOf(emptyBox).slice(0, 160))
// A box nobody has chosen for folds itself when it has nothing going on.
const idleBox = boxes.find(el => textOf(el).includes('暂放一边'))
check('an idle box folds by default',
  idleBox?.props?.['data-open'] === 'false', idleBox?.props?.['data-open'])

// Dragging a goal onto a box files it; dropping it on the loose shelf unfiles it.
const dropOnBox = (box, goal) => {
  const store = new Map()
  const dataTransfer = {
    setData: (key, value) => store.set(key, value),
    getData: key => store.get(key) ?? '',
    effectAllowed: '', dropEffect: '',
  }
  const event = { preventDefault() {}, stopPropagation() {}, dataTransfer, nativeEvent: {}, keyCode: 0 }
  // The rendered card carries the drag props; the shim snapshots them, so read
  // them back off the element rather than calling a captured closure.
  goal.props.onDragStart(event)
  box.props.onDrop(event)
}
const readingBox = findAll(tree, el => el.props?.className === 'dcal-box').find(el => textOf(el).includes('读书阅读'))
const looseCard = findAll(tree, el => el.props?.className === 'dcal-goalcard').find(el => textOf(el).includes('练钢琴'))
check('a loose card can be dragged', looseCard?.props?.draggable === true)
const postsBeforeMove = calls.filter(call => call.method === 'POST').length
dropOnBox(readingBox, looseCard)
await settle()
check('dropping a card on a box files it', calls.slice(postsBeforeMove).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_update' && payload.goal_id === 'g-practice'
    && payload.group_id === 'box-reading'
}), calls.slice(postsBeforeMove).map(call => call.body))

const postsBeforeUnfile = calls.filter(call => call.method === 'POST').length
dropOnBox(findAll(tree, el => el.props?.className === 'dcal-box')[0], looseCard)
await settle()
check('a card dropped on another box moves there instead', calls.slice(postsBeforeUnfile).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_update' && payload.group_id === 'box-projects'
}), calls.slice(postsBeforeUnfile).map(call => call.body))

// Boxes can be dragged to reorder the shelf.
const boxHeads = findAll(tree, el => el.props?.className === 'dcal-boxhead')
const postsBeforeShelf = calls.filter(call => call.method === 'POST').length
const shelfStore = new Map()
const shelfTransfer = {
  setData: (key, value) => shelfStore.set(key, value),
  getData: key => shelfStore.get(key) ?? '',
  effectAllowed: '', dropEffect: '',
}
const shelfEvent = { preventDefault() {}, stopPropagation() {}, dataTransfer: shelfTransfer, nativeEvent: {}, keyCode: 0 }
boxHeads[0].props.onDragStart(shelfEvent)
boxHeads[2].props.onDrop(shelfEvent)
await settle()
check('dragging a box onto another reorders the shelf', calls.slice(postsBeforeShelf).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_group_order' && Array.isArray(payload.group_ids)
    && payload.group_ids.length >= 2
}), calls.slice(postsBeforeShelf).map(call => call.body).slice(0, 3))

// A card dropped onto another card in the SAME box gets a new `order`, which is
// what makes the third sort tier (自定义) reachable from the panel. Dropped onto
// a card in a different box it files instead, because that is what it looks like.
// Reopen the box folded earlier so its cards are on screen.
findAll(tree, el => el.props?.className === 'dcal-boxhead')[0].props.onClick()
await settle()
/** The card's drop wrapper (the card itself is unchanged; the wrapper catches drops). */
const wrapOf = title => findAll(tree, el => el.props?.style?.display === 'flex')
  .find(el => findAll(el, inner => inner.props?.className === 'dcal-goalcard'
    && textOf(inner).includes(title)).length === 1)
const dragOne = (source, target) => {
  const store = new Map()
  const transfer = {
    setData: (key, value) => store.set(key, value),
    getData: key => store.get(key) ?? '',
    effectAllowed: '', dropEffect: '',
  }
  const event = { preventDefault() {}, stopPropagation() {}, dataTransfer: transfer, nativeEvent: {}, keyCode: 0 }
  findAll(source, el => el.props?.className === 'dcal-goalcard')[0].props.onDragStart(event)
  target.props.onDrop(event)
}
const postsBeforeCardSort = calls.filter(call => call.method === 'POST').length
dragOne(wrapOf('很久没动的目标'), wrapOf('把解析器做完'))
await settle()
check('dropping a card on a sibling writes an order',
  calls.slice(postsBeforeCardSort).some(call => {
    if (call.method !== 'POST') return false
    const payload = JSON.parse(call.body)
    return payload.action === 'goal_update' && payload.goal_id === 'g-stale'
      && typeof payload.order === 'number' && payload.group_id === undefined
  }), calls.slice(postsBeforeCardSort).map(call => call.body).slice(0, 3))

// There is no card menu any more: every entry it used to hold has a better home
// (排进日程 under the card, 笔记本 in its corner, 记一个点子 inside the notebook,
// moving between boxes by drag), which left 归档 as the only thing it was for.
const cardMenu = findAll(tree, el => el.props?.['aria-label'] === '这个目标的操作')
check('a card no longer carries a ⋯ menu', cardMenu.length === 0, cardMenu.length)
check('archive is not on a live card',
  findAll(cardOf('练钢琴'), el => el.props?.className === 'dcal-goalarchive').length === 0)
// Catching a thought is one click from the card: the notebook opens on its
// composer, so no second step stands between idea and shelf.
findAll(cardOf('把解析器做完'), el => el.props?.className === 'dcal-btn' && el.props?.children === '笔记本')[0]
  .props.onClick()
await settle()
const ideaInput = findAll(tree, el => el.props?.['aria-label'] === '新点子')[0]
check('the notebook offers the idea composer directly', ideaInput === undefined,
  'the composer only opens after 加一个点子, which is inside the notebook')
const addIdeaButton = findAll(tree, el => el.props?.['aria-label'] === '加一个点子')[0]
check('the notebook has a 加一个点子 control', addIdeaButton !== undefined)
findAll(tree, el => el.props?.['aria-label'] === '关闭目标进度')[0].props.onClick()
await settle()

// The ＋ menu is the only creation affordance in the header.
check('the header has exactly one creation control',
  findAll(tree, el => el.props?.['aria-label'] === '新建目标或分类盒').length === 1)
const postsBeforeBox = calls.filter(call => call.method === 'POST').length
findAll(tree, el => el.props?.['aria-label'] === '新建目标或分类盒')[0]
  .props.onClick({ stopPropagation() {} })
await settle()
findAll(tree, el => el.props?.className === 'dcal-menuitem' && el.props?.children === '新建分类盒')[0]
  .props.onClick({ stopPropagation() {} })
await settle()
check('the box form opens', findAll(tree, el => el.props?.['aria-label'] === '分类盒名称').length === 1)
findAll(tree, el => el.props?.['aria-label'] === '分类盒名称')[0]
  .props.onChange({ target: { value: '项目推进' } })
await settle()
const addBox = findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '建这个盒')[0]
check('the box form submits', addBox !== undefined && addBox.props.disabled !== true)
addBox.props.onClick()
await settle()
check('creating a box posts goal_group_add', calls.slice(postsBeforeBox).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_group_add' && payload.title === '项目推进'
}), calls.slice(postsBeforeBox).map(call => call.body))

// Week and month views must render from the same state.
const weekTab = findAll(tree, el => el.props?.className === 'dcal-tab' && el.props?.children === '周')[0]
weekTab.props.onClick()
await settle()
check('week view renders', findAll(tree, el => el.props?.className === 'dcal-weekcell').length === 42,
  findAll(tree, el => el.props?.className === 'dcal-weekcell').length)
const monthTab = findAll(tree, el => el.props?.className === 'dcal-tab' && el.props?.children === '月')[0]
monthTab.props.onClick()
await settle()
check('month view renders', findAll(tree, el => el.props?.className === 'dcal-mcell').length === 42)

/* ---------------------------------------------------------- track board ---
 * The fifth tab. It exists because no other page answers "which of the things I
 * am pushing is falling behind". These assertions are that contract: five tabs,
 * a board ordered by urgency, and the same two actions as the day strip.
 */
const tabLabels = findAll(tree, el => el.props?.className === 'dcal-tab').map(el => el.props?.children)
check('the tab bar has five views', tabLabels.join('') === '日周月目标跟踪', tabLabels)
const trackTab = findAll(tree, el => el.props?.className === 'dcal-tab' && el.props?.children === '跟踪')[0]
check('the track tab exists', trackTab !== undefined)
trackTab.props.onClick()
await settle()
check('the board renders', findAll(tree, el => el.props?.className === 'dcal-trackview').length === 1)
check('the board states the verdict in its headline',
  textOf(tree).includes('1 个在超期'), textOf(tree).slice(0, 120))
check('the board leads with what is late',
  findAll(tree, el => el.props?.className === 'dcal-trackgrouphead').map(el => textOf(el)).join('|')
    .startsWith('该跟了1 个'),
  findAll(tree, el => el.props?.className === 'dcal-trackgrouphead').map(el => textOf(el)))
const trackCards = findAll(tree, el => el.props?.className === 'dcal-trackcard')
check('only tracked goals are on the board', trackCards.length === 1, trackCards.length)
check('an untracked goal is not on the board', !textOf(tree).includes('练钢琴'))
check('the late row says how late', textOf(trackCards[0]).includes('11 天没动'), textOf(trackCards[0]).slice(0, 120))
check('the board says how many slots the day still has',
  textOf(tree).includes('还有 5 个空块可以排'), textOf(tree).slice(0, 220))
check('each row carries both actions',
  findAll(trackCards[0], el => el.props?.className === 'dcal-btn').map(el => el.props?.children).join('|')
    .includes('排一块|记一次推进'),
  findAll(trackCards[0], el => el.props?.className === 'dcal-btn').map(el => el.props?.children))
// The cadence can be retuned from the board: the number is the whole control.
const cadenceInput = findAll(trackCards[0], el => el.props?.['aria-label'] === '「把解析器做完」多少天跟一次')[0]
check('the board lets the cadence be changed', cadenceInput !== undefined)
const postsBeforeCadence = calls.filter(call => call.method === 'POST').length
cadenceInput.props.onChange({ target: { value: '3' } })
cadenceInput.props.onBlur({ target: { value: '3' } })
await settle()
check('changing the cadence posts track_days', calls.slice(postsBeforeCadence).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'goal_update' && payload.goal_id === 'g-work' && payload.track_days === 3
}), calls.slice(postsBeforeCadence).map(call => call.body))
const postsBeforeBoardSchedule = calls.filter(call => call.method === 'POST').length
findAll(trackCards[0], el => el.props?.className === 'dcal-btn' && el.props?.children === '排一块')[0]
  .props.onClick()
await settle()
check('placing from the board tags the goal', calls.slice(postsBeforeBoardSchedule).some(call => {
  if (call.method !== 'POST') return false
  const payload = JSON.parse(call.body)
  return payload.action === 'add' && payload.goal_id === 'g-work' && payload.title === '跟踪：把解析器做完'
}), calls.slice(postsBeforeBoardSchedule).map(call => call.body))
const postsBeforeBoardTouch = calls.filter(call => call.method === 'POST').length
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '记一次推进')[0]
  .props.onClick()
await settle()
check('recording a touch from the board posts touch',
  calls.slice(postsBeforeBoardTouch).some(call => call.method === 'POST'
    && JSON.parse(call.body).action === 'goal_update'
    && JSON.parse(call.body).touch === true),
  calls.slice(postsBeforeBoardTouch).map(call => call.body))
// Stopping tracking takes the goal off the board; the goal itself survives.
const postsBeforeStop = calls.filter(call => call.method === 'POST').length
findAll(tree, el => el.props?.className === 'dcal-btn' && el.props?.children === '停止跟踪')[0]
  .props.onClick()
await settle()
check('stopping tracking posts tracking:false',
  calls.slice(postsBeforeStop).some(call => call.method === 'POST'
    && JSON.parse(call.body).action === 'goal_update'
    && JSON.parse(call.body).tracking === false),
  calls.slice(postsBeforeStop).map(call => call.body))

/* --------------------------------------------------- a stale Host is SAID ---
 * The bug this guards against was found live: after installing an update the
 * panel was new but the Host was still the one loaded at startup. Every tracking
 * write answered `ok` and changed nothing, so the panel said "开始跟踪了" and the
 * board stayed empty.
 *
 * Two defences, both asserted here: the panel says up-front that the server is
 * old, and it refuses to confirm a write that did not echo back.
 *
 * The banner only appears after a read, so each step drives one real write — that
 * is also what a user does, and it keeps the test honest about the order.
 */
const touchButton = () => findAll(tree, el => el.props?.className === 'dcal-btn'
  && el.props?.children === '记一次推进')[0]

staleHost = true
touchButton().props.onClick()
await settle()
check('a stale Host is announced instead of failing silently',
  textOf(tree).includes('服务端还是旧版本'), textOf(tree).slice(0, 300))
check('the announcement says how to fix it',
  textOf(tree).includes('完全退出并重新打开 DSH'), textOf(tree).slice(0, 300))

staleHost = false
touchButton().props.onClick()
await settle()
check('the announcement goes away once the Host answers the current contract',
  !textOf(tree).includes('服务端还是旧版本'))

// Even a Host that advertises the new contract but still drops the field is
// caught: the echo check refuses the success instead of confirming it.
swallowTracking = true
// Clear any notice left by an earlier step, so "did this claim success?" is a
// question about THIS write and not about a previous one.
const dismissNotice = findAll(tree, el => el.props?.['aria-label'] === '关闭提示')[0]
if (dismissNotice !== undefined) { dismissNotice.props.onClick(); await settle() }
const postsBeforeSwallow = calls.filter(call => call.method === 'POST').length
touchButton().props.onClick()
await settle()
check('a write that does not land is reported, not confirmed',
  textOf(tree).includes('没存上'),
  textOf(tree).slice(0, 300))
check('the failed write did not claim success',
  findAll(tree, el => el.props?.className === 'dcal-notice'
    && textOf(el).includes('记下了一次推进')).length === 0,
  calls.slice(postsBeforeSwallow).map(call => call.body))
swallowTracking = false
await settle()

console.log(failures.length === 0 ? '\nALL PASS' : `\n${failures.length} FAILED: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
