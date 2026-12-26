/*!
 * Cities: Skylines II UI Module
 *
 * Id: SkylinesMapPlanner
 * Author: legeling
 * Version: 1.0.6
 * Dependencies:
 */

// index.tsx
var host = window;
var React = host.React;
var { bindValue, useValue, trigger } = host["cs2/api"];
var { Tooltip, Scrollable } = host["cs2/ui"];
var KEYS = Object.freeze({
  group: "SkylinesMapPlanner",
  state: "state",
  open: "open",
  toggle: "togglePanel",
  command: "command",
  toolbar: "GameTopLeft",
  game: "Game"
});
var ACTION = Object.freeze({
  export: "Export",
  workspace: "OpenWorkspace",
  website: "OpenWebsite",
  refresh: "Refresh",
  search: "SearchOnline",
  download: "OnlinePlan",
  select: "Inbox",
  import: "Import",
  maps: "ToggleMaps",
  overlay: "ShowOverlay",
  phase: "visiblePhase",
  opacity: "Opacity"
});
var OPACITY = Object.freeze({
  min: 10,
  max: 100,
  step: 5
});
var PRESETS = Object.freeze([
  ["PresetAll", "全部显示", "Show all"],
  ["PresetHighways", "只看高速", "Highways"],
  ["PresetRoadsAndZones", "道路+分区", "Roads + zones"],
  ["PresetTransit", "只看公交", "Transit"]
]);
var PHASES = Object.freeze([
  [1, "一期起步", "P1 Start"],
  [2, "至二期", "P1–2"],
  [3, "至三期", "P1–3"],
  [0, "全部", "All"]
]);
var LEVELS = Object.freeze([
  ["All", "LevelAll", "全层", "All levels"],
  ["Underground", "LevelUnderground", "地下", "Underground"],
  ["Ground", "LevelGround", "地面", "Ground"],
  ["Elevated", "LevelElevated", "高架", "Elevated"]
]);
var LAYERS = Object.freeze([
  ["Zones", "分区与设施", "Zones & facilities"],
  ["Arterials", "市内道路", "City streets"],
  ["Highways", "高速与立交", "Highways & junctions"],
  ["Transit", "公交与轨交", "Public transit"],
  ["Notes", "地标与提示", "Landmarks & tips"],
  ["ShowCalibration", "对齐参考格", "Reference grid"]
]);
var LEGEND = Object.freeze([
  ["白双边和横杠为高架，实心宽带为地面，虚线和洞口杠为地下。", "White rails and ticks mark bridges. Solid bands mark streets. Dashes with end bars mark tunnels."],
  ["高速橙色，主干道黄色，次干道浅蓝，支路白色，橙色圈为立交。", "Orange highways and junctions · yellow arterials · blue collectors · white local roads."],
  ["斜纹分区按住宅绿、商业蓝、办公紫、工业黄区分。", "Hatching marks zones. Green homes · blue shops · purple offices · yellow industry."],
  ["粉、红、青线分别为地铁、铁路、电车。白框为设施，红虚框表示空间不足。", "Pink metro · red rail · cyan tram. White plots fit facilities. Dashed red plots need space."]
]);
var stateBinding = bindValue(KEYS.group, KEYS.state, null);
var openBinding = bindValue(KEYS.group, KEYS.open, false);
var hasCSS = true;
function send(action, value = "") {
  trigger(KEYS.group, KEYS.command, action, value);
}
function toggle() {
  trigger(KEYS.group, KEYS.toggle);
}
function language(chinese) {
  return (zh, en) => {
    if (chinese) {
      return zh;
    }
    return en;
  };
}
function active(enabled) {
  if (enabled) {
    return "smp-on";
  }
  return "";
}
function Launcher() {
  const state = useValue(stateBinding);
  const open = useValue(openBinding);
  if (!state) {
    return null;
  }
  const name = language(state.Chinese)("天际线规划器", "Skylines Map Planner");
  return /* @__PURE__ */ React.createElement(Tooltip, { tooltip: name }, /* @__PURE__ */ React.createElement(
    "button",
    {
      className: "smp-launch " + active(open || state.ShowOverlay),
      onClick: toggle,
      onContextMenu: (event) => {
        event.preventDefault();
        send(ACTION.overlay);
      }
    },
    /* @__PURE__ */ React.createElement("div", { className: "smp-compass" }, /* @__PURE__ */ React.createElement("div", { className: "smp-needle" }))
  ));
}
function Opacity({ value, label }) {
  const [preview, setPreview] = React.useState(null);
  const cleanup = React.useRef(() => {
  });
  React.useEffect(() => () => cleanup.current(), []);
  let percent = value;
  if (preview !== null) {
    percent = preview;
  }
  const span = OPACITY.max - OPACITY.min;
  function commit(next) {
    const clamped = Math.max(OPACITY.min, Math.min(OPACITY.max, next));
    if (clamped !== value) {
      send(ACTION.opacity, String(clamped));
    }
  }
  function drag(event) {
    cleanup.current();
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) {
      return;
    }
    const read = (x) => Math.round(OPACITY.min + span * Math.max(0, Math.min(1, (x - box.left) / box.width)));
    const move = (e) => setPreview(read(e.clientX));
    const release = (e) => {
      cleanup.current();
      setPreview(null);
      commit(read(e.clientX));
    };
    setPreview(read(event.clientX));
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", release);
    cleanup.current = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", release);
    };
  }
  return /* @__PURE__ */ React.createElement("div", { className: "smp-row smp-opacity" }, /* @__PURE__ */ React.createElement("div", null, label), /* @__PURE__ */ React.createElement("button", { onClick: () => commit(value - OPACITY.step) }, "−"), /* @__PURE__ */ React.createElement("div", { className: "smp-track", onMouseDown: drag }, /* @__PURE__ */ React.createElement("div", { className: "smp-fill", style: { width: (percent - OPACITY.min) * OPACITY.max / span + "%" } }, /* @__PURE__ */ React.createElement("div", { className: "smp-knob" }))), /* @__PURE__ */ React.createElement("div", { className: "smp-value" }, percent, "%"), /* @__PURE__ */ React.createElement("button", { onClick: () => commit(value + OPACITY.step) }, "+"));
}
function Controls({ state }) {
  const [legend, showLegend] = React.useState(false);
  const [online, showOnline] = React.useState(false);
  const t = language(state.Chinese);
  let rows = state.Local;
  let select = ACTION.select;
  let hint = state.EmptyMessage;
  let overlay = t("关", "Off");
  let maps = t("只看本图", "This map");
  if (state.ShowOverlay) {
    overlay = t("开", "On");
  }
  if (state.ShowAllMaps) {
    maps = t("全部地图", "All maps");
  }
  if (online) {
    rows = state.Online;
    select = ACTION.download;
    hint = state.Status;
  }
  function changeSource(action, useOnline) {
    showOnline(useOnline);
    send(action);
  }
  return /* @__PURE__ */ React.createElement("div", { className: "smp-panel" }, /* @__PURE__ */ React.createElement("div", { className: "smp-row smp-title" }, /* @__PURE__ */ React.createElement("div", { className: "smp-name" }, state.Title), /* @__PURE__ */ React.createElement("button", { className: active(legend), onClick: () => showLegend(!legend) }, t("图例", "Legend")), /* @__PURE__ */ React.createElement("button", { onClick: () => send(ACTION.website) }, t("官网", "Site")), /* @__PURE__ */ React.createElement("button", { className: active(state.ShowOverlay), onClick: () => send(ACTION.overlay) }, overlay), /* @__PURE__ */ React.createElement("button", { className: "smp-close", onClick: toggle }, "×")), /* @__PURE__ */ React.createElement(Scrollable, { vertical: true, className: "smp-body" }, legend && /* @__PURE__ */ React.createElement("div", { className: "smp-legend" }, LEGEND.map(([zh, en]) => /* @__PURE__ */ React.createElement("div", { key: en }, t(zh, en)))), /* @__PURE__ */ React.createElement("div", { className: "smp-heading" }, t("1   导出当前地图", "1   Export current map")), /* @__PURE__ */ React.createElement("div", { className: "smp-row" }, /* @__PURE__ */ React.createElement("button", { className: "smp-export", disabled: state.ExportPending, onClick: () => send(ACTION.export) }, t("导出地图并复制 AI 提示词", "Export map & copy AI prompt")), /* @__PURE__ */ React.createElement("button", { onClick: () => send(ACTION.workspace) }, t("打开目录", "Open folder"))), /* @__PURE__ */ React.createElement("div", { className: "smp-heading" }, t("2   选择或搜索规划", "2   Choose or search for a plan")), /* @__PURE__ */ React.createElement("div", { className: "smp-row smp-sources" }, /* @__PURE__ */ React.createElement("button", { className: active(!online), onClick: () => changeSource(ACTION.refresh, false) }, t("本机规划", "Local")), /* @__PURE__ */ React.createElement("button", { className: active(online), disabled: state.OnlineBusy, onClick: () => changeSource(ACTION.search, true) }, t("搜当前地图在线规划", "Search this map")), /* @__PURE__ */ React.createElement("button", { onClick: () => changeSource(ACTION.import, false) }, t("导入下载", "Downloads")), /* @__PURE__ */ React.createElement("button", { className: active(state.ShowAllMaps), onClick: () => changeSource(ACTION.maps, false) }, maps, " ⇄")), /* @__PURE__ */ React.createElement(Scrollable, { vertical: true, className: "smp-list" }, rows.length === 0 && /* @__PURE__ */ React.createElement("div", { className: "smp-empty" }, hint), rows.map((row) => /* @__PURE__ */ React.createElement(
    "button",
    {
      key: row.Id,
      className: active(!online && row.Id === state.Selected),
      disabled: online && state.OnlineBusy,
      onClick: () => send(select, row.Id)
    },
    row.Label
  ))), /* @__PURE__ */ React.createElement("div", { className: "smp-heading" }, t("3   快速开关与高程分层", "3   Layers & elevation")), /* @__PURE__ */ React.createElement("div", { className: "smp-row smp-equal" }, PRESETS.map(([key, zh, en]) => /* @__PURE__ */ React.createElement("button", { key, onClick: () => send(key) }, t(zh, en)))), /* @__PURE__ */ React.createElement("div", { className: "smp-row smp-equal" }, LEVELS.map(([level, key, zh, en]) => /* @__PURE__ */ React.createElement(
    "button",
    {
      key,
      className: active(level === state.Level),
      onClick: () => send(key)
    },
    t(zh, en)
  ))), state.hasPhasing && /* @__PURE__ */ React.createElement("div", { className: "smp-row smp-equal" }, PHASES.map(([phase, zh, en]) => /* @__PURE__ */ React.createElement(
    "button",
    {
      key: phase,
      className: active(phase === state.visiblePhase),
      onClick: () => send(ACTION.phase, String(phase))
    },
    t(zh, en)
  ))), /* @__PURE__ */ React.createElement("div", { className: "smp-layers" }, LAYERS.map(([key, zh, en]) => /* @__PURE__ */ React.createElement("button", { key, className: active(state[key]), onClick: () => send(key) }, /* @__PURE__ */ React.createElement("div", { className: "smp-dot" }), t(zh, en)))), /* @__PURE__ */ React.createElement(Opacity, { value: state.Opacity, label: t("透明度", "Opacity") })), /* @__PURE__ */ React.createElement(Scrollable, { vertical: true, className: "smp-footer" }, state.Warning && /* @__PURE__ */ React.createElement("div", { className: "smp-warning" }, state.Warning), /* @__PURE__ */ React.createElement("div", null, state.Status)));
}
function Panel() {
  const state = useValue(stateBinding);
  const open = useValue(openBinding);
  if (!open || !state || !state.Ready) {
    return null;
  }
  return /* @__PURE__ */ React.createElement(Controls, { state });
}
function register(moduleRegistry) {
  moduleRegistry.append(KEYS.toolbar, Launcher);
  moduleRegistry.append(KEYS.game, Panel);
}
export {
  register as default,
  hasCSS
};
