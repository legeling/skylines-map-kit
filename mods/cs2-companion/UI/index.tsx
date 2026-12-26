import type * as ReactTypes from 'react'

// 游戏通过 window 提供 React 与 cs2/*，使用宿主的同一份 React，避免两个 hook 调度器。
interface Binding<T> {
  value: T
}

interface GameWindow extends Window {
  React: typeof ReactTypes
  'cs2/api': {
    bindValue<T>(group: string, name: string, fallback: T): Binding<T>
    useValue<T>(binding: Binding<T>): T
    trigger(group: string, name: string, ...args: string[]): void
  }
  'cs2/ui': {
    Tooltip: ReactTypes.ComponentType<{ tooltip: string, children: ReactTypes.ReactElement }>
    Scrollable: ReactTypes.ComponentType<ReactTypes.PropsWithChildren<{ vertical: boolean, className: string }>>
  }
}

interface Registry {
  append(target: 'GameTopLeft' | 'Game', component: ReactTypes.ComponentType): void
}

interface Entry {
  Id: string
  Label: string
}

interface State {
  Ready: boolean
  Chinese: boolean
  Title: string
  ShowOverlay: boolean
  ExportPending: boolean
  OnlineBusy: boolean
  ShowAllMaps: boolean
  Zones: boolean
  Arterials: boolean
  Highways: boolean
  Transit: boolean
  Notes: boolean
  ShowCalibration: boolean
  hasPhasing: boolean
  visiblePhase: number
  Level: string
  Opacity: number
  Local: Entry[]
  Online: Entry[]
  Selected: string
  EmptyMessage: string
  Status: string
  Warning: string
}

const host = window as unknown as GameWindow
const React = host.React
const { bindValue, useValue, trigger } = host['cs2/api']
const { Tooltip, Scrollable } = host['cs2/ui']

const KEYS = Object.freeze({
  group: 'SkylinesMapPlanner',
  state: 'state',
  open: 'open',
  toggle: 'togglePanel',
  command: 'command',
  toolbar: 'GameTopLeft',
  game: 'Game'
})
const ACTION = Object.freeze({
  export: 'Export',
  workspace: 'OpenWorkspace',
  website: 'OpenWebsite',
  refresh: 'Refresh',
  search: 'SearchOnline',
  download: 'OnlinePlan',
  select: 'Inbox',
  import: 'Import',
  maps: 'ToggleMaps',
  overlay: 'ShowOverlay',
  phase: 'visiblePhase',
  opacity: 'Opacity'
})
const OPACITY = Object.freeze({
  min: 10,
  max: 100,
  step: 5
})
const PRESETS = Object.freeze([
  ['PresetAll', '全部显示', 'Show all'],
  ['PresetHighways', '只看高速', 'Highways'],
  ['PresetRoadsAndZones', '道路+分区', 'Roads + zones'],
  ['PresetTransit', '只看公交', 'Transit']
] as const)
const PHASES = Object.freeze([
  [1, '一期起步', 'P1 Start'],
  [2, '至二期', 'P1–2'],
  [3, '至三期', 'P1–3'],
  [0, '全部', 'All']
] as const)
const LEVELS = Object.freeze([
  ['All', 'LevelAll', '全层', 'All levels'],
  ['Underground', 'LevelUnderground', '地下', 'Underground'],
  ['Ground', 'LevelGround', '地面', 'Ground'],
  ['Elevated', 'LevelElevated', '高架', 'Elevated']
] as const)
const LAYERS = Object.freeze([
  ['Zones', '分区与设施', 'Zones & facilities'],
  ['Arterials', '市内道路', 'City streets'],
  ['Highways', '高速与立交', 'Highways & junctions'],
  ['Transit', '公交与轨交', 'Public transit'],
  ['Notes', '地标与提示', 'Landmarks & tips'],
  ['ShowCalibration', '对齐参考格', 'Reference grid']
] as const)
const LEGEND = Object.freeze([
  ['白双边和横杠为高架，实心宽带为地面，虚线和洞口杠为地下。', 'White rails and ticks mark bridges. Solid bands mark streets. Dashes with end bars mark tunnels.'],
  ['高速橙色，主干道黄色，次干道浅蓝，支路白色，橙色圈为立交。', 'Orange highways and junctions · yellow arterials · blue collectors · white local roads.'],
  ['斜纹分区按住宅绿、商业蓝、办公紫、工业黄区分。', 'Hatching marks zones. Green homes · blue shops · purple offices · yellow industry.'],
  ['粉、红、青线分别为地铁、铁路、电车。白框为设施，红虚框表示空间不足。', 'Pink metro · red rail · cyan tram. White plots fit facilities. Dashed red plots need space.']
] as const)

const stateBinding = bindValue<State | null>(KEYS.group, KEYS.state, null)
const openBinding = bindValue(KEYS.group, KEYS.open, false)

// 游戏加载器根据此导出决定是否加载同目录同名样式表。
export const hasCSS = true

/** 只把操作和标识交给后端，不在前端猜测磁盘路径或发起网络请求。
 * @throws 游戏注销绑定后调用会由宿主报告错误。
 */
function send(action: string, value = '') {
  trigger(KEYS.group, KEYS.command, action, value)
}

/** 浮窗和按钮位于两个 UI 插槽，使用同一个游戏绑定同步开关。
 * @throws 游戏注销绑定后调用会由宿主报告错误。
 */
function toggle() {
  trigger(KEYS.group, KEYS.toggle)
}

/** 双语选择跟随存档当前语言，用户提供的地图名和文件名不参与翻译。 */
function language(chinese: boolean) {
  return (zh: string, en: string) => {
    if (chinese) {
      return zh
    }
    return en
  }
}

/** 激活态保留面板底色和布局，不因开关导致按钮位移。 */
function active(enabled: boolean) {
  if (enabled) {
    return 'smp-on'
  }
  return ''
}

/** 游戏原生提示框包裹罗盘按钮。右键只控制叠图，不影响面板的展开状态。
 * @throws 宿主无法读取绑定时由游戏 UI 错误边界处理。
 */
function Launcher() {
  const state = useValue(stateBinding)
  const open = useValue(openBinding)
  if (!state) {
    return null
  }
  const name = language(state.Chinese)('天际线规划器', 'Skylines Map Planner')
  return <Tooltip tooltip={name}>
    <button className={'smp-launch ' + active(open || state.ShowOverlay)} onClick={toggle}
      onContextMenu={event => {
        event.preventDefault()
        send(ACTION.overlay)
      }}>
      <div className="smp-compass"><div className="smp-needle" /></div>
    </button>
  </Tooltip>
}

/** 拖动时仅在本地预览，松开后才提交，避免重建数万条道路图元。卸载时撤销全局监听。
 * @throws 游戏注销触发器后提交更改时由宿主报告错误。
 */
function Opacity({ value, label }: { value: number, label: string }) {
  const [preview, setPreview] = React.useState<number | null>(null)
  const cleanup = React.useRef<() => void>(() => {})
  React.useEffect(() => () => cleanup.current(), [])
  let percent = value
  if (preview !== null) {
    percent = preview
  }
  const span = OPACITY.max - OPACITY.min

  function commit(next: number) {
    const clamped = Math.max(OPACITY.min, Math.min(OPACITY.max, next))
    if (clamped !== value) {
      send(ACTION.opacity, String(clamped))
    }
  }

  /** 按下时记录轨道位置，使鼠标移出轨道后仍能在端点松开。 */
  function drag(event: ReactTypes.MouseEvent<HTMLDivElement>) {
    cleanup.current()
    const box = event.currentTarget.getBoundingClientRect()
    if (!box.width) {
      return
    }
    const read = (x: number) => Math.round(OPACITY.min + span * Math.max(0, Math.min(1, (x - box.left) / box.width)))
    const move = (e: MouseEvent) => setPreview(read(e.clientX))
    const release = (e: MouseEvent) => {
      cleanup.current()
      setPreview(null)
      commit(read(e.clientX))
    }
    setPreview(read(event.clientX))
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', release)
    cleanup.current = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', release)
    }
  }

  return <div className="smp-row smp-opacity">
    <div>{label}</div>
    <button onClick={() => commit(value - OPACITY.step)}>−</button>
    <div className="smp-track" onMouseDown={drag}>
      <div className="smp-fill" style={{ width: ((percent - OPACITY.min) * OPACITY.max / span) + '%' }}>
        <div className="smp-knob" />
      </div>
    </div>
    <div className="smp-value">{percent}%</div>
    <button onClick={() => commit(value + OPACITY.step)}>+</button>
  </div>
}

/** 仅保留列表模式和图例折叠状态；所有影响地图的值都来自后端快照。
 * @throws 游戏已注销触发器时由宿主报告命令发送失败。
 */
function Controls({ state }: { state: State }) {
  const [legend, showLegend] = React.useState(false)
  const [online, showOnline] = React.useState(false)
  const t = language(state.Chinese)
  let rows = state.Local
  let select: string = ACTION.select
  let hint = state.EmptyMessage
  let overlay = t('关', 'Off')
  let maps = t('只看本图', 'This map')
  if (state.ShowOverlay) {
    overlay = t('开', 'On')
  }
  if (state.ShowAllMaps) {
    maps = t('全部地图', 'All maps')
  }
  if (online) {
    rows = state.Online
    select = ACTION.download
    hint = state.Status
  }

  /** 列表切换只改变视图，切到本地列表时同时刷新磁盘记录。 */
  function changeSource(action: string, useOnline: boolean) {
    showOnline(useOnline)
    send(action)
  }

  return <div className="smp-panel">
    <div className="smp-row smp-title">
      <div className="smp-name">{state.Title}</div>
      <button className={active(legend)} onClick={() => showLegend(!legend)}>{t('图例', 'Legend')}</button>
      <button onClick={() => send(ACTION.website)}>{t('官网', 'Site')}</button>
      <button className={active(state.ShowOverlay)} onClick={() => send(ACTION.overlay)}>{overlay}</button>
      <button className="smp-close" onClick={toggle}>×</button>
    </div>
    <Scrollable vertical className="smp-body">
      {legend && <div className="smp-legend">{LEGEND.map(([zh, en]) => <div key={en}>{t(zh, en)}</div>)}</div>}
      <div className="smp-heading">{t('1   导出当前地图', '1   Export current map')}</div>
      <div className="smp-row">
        <button className="smp-export" disabled={state.ExportPending} onClick={() => send(ACTION.export)}>
          {t('导出地图并复制 AI 提示词', 'Export map & copy AI prompt')}
        </button>
        <button onClick={() => send(ACTION.workspace)}>{t('打开目录', 'Open folder')}</button>
      </div>
      <div className="smp-heading">{t('2   选择或搜索规划', '2   Choose or search for a plan')}</div>
      <div className="smp-row smp-sources">
        <button className={active(!online)} onClick={() => changeSource(ACTION.refresh, false)}>{t('本机规划', 'Local')}</button>
        <button className={active(online)} disabled={state.OnlineBusy} onClick={() => changeSource(ACTION.search, true)}>
          {t('搜当前地图在线规划', 'Search this map')}
        </button>
        <button onClick={() => changeSource(ACTION.import, false)}>{t('导入下载', 'Downloads')}</button>
        <button className={active(state.ShowAllMaps)} onClick={() => changeSource(ACTION.maps, false)}>{maps} ⇄</button>
      </div>
      <Scrollable vertical className="smp-list">
        {rows.length === 0 && <div className="smp-empty">{hint}</div>}
        {rows.map(row => <button key={row.Id} className={active(!online && row.Id === state.Selected)}
          disabled={online && state.OnlineBusy} onClick={() => send(select, row.Id)}>{row.Label}</button>)}
      </Scrollable>
      <div className="smp-heading">{t('3   快速开关与高程分层', '3   Layers & elevation')}</div>
      <div className="smp-row smp-equal">
        {PRESETS.map(([key, zh, en]) => <button key={key} onClick={() => send(key)}>{t(zh, en)}</button>)}
      </div>
      <div className="smp-row smp-equal">
        {LEVELS.map(([level, key, zh, en]) => <button key={key} className={active(level === state.Level)}
          onClick={() => send(key)}>{t(zh, en)}</button>)}
      </div>
      {state.hasPhasing && <div className="smp-row smp-equal">
        {PHASES.map(([phase, zh, en]) => <button key={phase} className={active(phase === state.visiblePhase)}
          onClick={() => send(ACTION.phase, String(phase))}>{t(zh, en)}</button>)}
      </div>}
      <div className="smp-layers">
        {LAYERS.map(([key, zh, en]) => <button key={key} className={active(state[key])} onClick={() => send(key)}>
          <div className="smp-dot" />{t(zh, en)}
        </button>)}
      </div>
      <Opacity value={state.Opacity} label={t('透明度', 'Opacity')} />
    </Scrollable>
    <Scrollable vertical className="smp-footer">
      {state.Warning && <div className="smp-warning">{state.Warning}</div>}
      <div>{state.Status}</div>
    </Scrollable>
  </div>
}

/** 关闭即卸载控制区，使滑动监听器、图例和在线选择不会跨存档残留。 */
function Panel() {
  const state = useValue(stateBinding)
  const open = useValue(openBinding)
  if (!open || !state || !state.Ready) {
    return null
  }
  return <Controls state={state} />
}

/** 由 CS2 模块加载器调用，两个挂载点分离可避开工具栏的裁剪范围。
 * @throws 宿主未提供原生模块注册表时无法挂载。
 */
export default function register(moduleRegistry: Registry) {
  moduleRegistry.append(KEYS.toolbar, Launcher)
  moduleRegistry.append(KEYS.game, Panel)
}
