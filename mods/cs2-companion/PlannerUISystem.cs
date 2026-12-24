using System;
using Colossal.UI.Binding;
using Game;
using Game.UI;
using SkylinesMapPlanner.Core;

namespace SkylinesMapPlanner.CS2
{
    /// <summary>通过游戏原生绑定连接左上角按钮、浮窗和已有设置。系统销毁时由基类注销绑定。</summary>
    public partial class PlannerUISystem : UISystemBase
    {
        private const string StateKey = "state";
        private const string OpenKey = "open";
        private const string ToggleKey = "togglePanel";
        private const string CommandKey = "command";
        private const int InitialVersion = -1;
        private ValueBinding<PanelState> state;
        private ValueBinding<bool> open;
        private PlanSession previous;
        private int version = InitialVersion;
        private bool duplicate;

        /// <summary>只在游戏画面挂载按钮，编辑器和主菜单仍使用原生选项。</summary>
        public override GameMode gameMode { get { return GameMode.Game; } }

        /// <summary>一次登记所有绑定。初值也可安全序列化，避免 UI 先订阅、存档后就绪时出现空引用。</summary>
        /// <exception cref="InvalidOperationException">原生绑定注册表不可用或已有同名绑定。</exception>
        protected override void OnCreate()
        {
            base.OnCreate();
            state = new ValueBinding<PanelState>(Mod.Name, StateKey, new PanelState(null));
            open = new ValueBinding<bool>(Mod.Name, OpenKey, false);
            AddBinding(state);
            AddBinding(open);
            AddBinding(new TriggerBinding(Mod.Name, ToggleKey, Toggle));
            AddBinding(new TriggerBinding<string, string>(Mod.Name, CommandKey, Execute));
        }

        /// <summary>开关面板不改变地面叠图。按钮和浮窗分别挂载在两个原生 UI 插槽。</summary>
        private void Toggle()
        {
            open.Update(!open.value);
        }

        /// <summary>回调只调用设置层；导出和联网仍沿用主循环和后台线程的交接路径。</summary>
        private void Execute(string action, string value)
        {
            var settings = Mod.Settings;
            try
            {
                settings?.PanelCommand(action, value);
            }
            catch (Exception error)
            {
                UnityEngine.Debug.LogException(error);
                settings?.Session?.Report(PlannerText.Error(error));
                version = InitialVersion;
            }
        }

        /// <summary>只在设置版本、会话或安装状态变化时推送。换城先关窗，防止误点上一城市的条目。</summary>
        protected override void OnUpdate()
        {
            base.OnUpdate();
            var settings = Mod.Settings;
            var session = settings?.Session;
            int current = settings?.GetVersion() ?? InitialVersion;
            if (previous == session && version == current && duplicate == Mod.DuplicateDetected)
            {
                return;
            }
            if (previous != session)
            {
                open.Update(false);
                previous = session;
            }
            version = current;
            duplicate = Mod.DuplicateDetected;
            state.Update(new PanelState(settings));
        }

        /// <summary>原生序列化直接读取同一份会话，不把测绘数据或几何数组传给浏览器。</summary>
        private sealed class PanelState : IJsonWritable
        {
            private const string Ready = "Ready";
            private const string Chinese = "Chinese";
            private const string Title = "Title";
            private const string Level = "Level";
            private const string Local = "Local";
            private const string Online = "Online";
            private const string Warning = "Warning";
            private const string Entry = "Entry";
            private const string Id = "Id";
            private const string Label = "Label";
            private static readonly PlannerText DuplicateWarning = new PlannerText(
                "检测到重复安装。请只保留本地版或 Paradox Mods 订阅版中的一份。",
                "Duplicate install detected. Keep either the local copy or the Paradox Mods subscription.");
            private readonly CompanionSettings settings;

            /// <summary>仅持有当前设置引用，首帧允许传空。</summary>
            internal PanelState(CompanionSettings settings)
            {
                this.settings = settings;
            }

            /// <summary>字段名与设置属性共用，切换语言不改文件标识和在线编号。</summary>
            /// <exception cref="InvalidOperationException">游戏写入器没有活动的绑定上下文。</exception>
            public void Write(IJsonWriter writer)
            {
                var session = settings?.Session;
                bool ready = session != null && settings.InCity;
                bool chinese = session?.UseChinese ?? CompanionSettings.IsChineseLocale();
                writer.TypeBegin(nameof(PanelState));
                Flag(writer, Ready, ready);
                Flag(writer, Chinese, chinese);
                string brand = PlannerText.EnglishName;
                if (chinese)
                {
                    brand = PlannerText.ChineseName;
                }
                Text(writer, Title, brand + " v" + PlannerText.ModVersion());
                if (ready)
                {
                    WriteSession(writer, session);
                }
                writer.TypeEnd();
            }

            /// <summary>只发送可见列表；选择键为相对路径，工作目录由后端决定。</summary>
            private void WriteSession(IJsonWriter writer, PlanSession session)
            {
                Flag(writer, nameof(settings.ExportPending), settings.ExportPending);
                Flag(writer, nameof(settings.ShowOverlay), settings.ShowOverlay);
                Flag(writer, nameof(settings.Zones), settings.Zones);
                Flag(writer, nameof(settings.Arterials), settings.Arterials);
                Flag(writer, nameof(settings.Highways), settings.Highways);
                Flag(writer, nameof(settings.Transit), settings.Transit);
                Flag(writer, nameof(settings.Notes), settings.Notes);
                Flag(writer, nameof(settings.ShowCalibration), settings.ShowCalibration);
                Flag(writer, nameof(session.ShowAllMaps), session.ShowAllMaps);
                Flag(writer, nameof(session.OnlineBusy), session.OnlineBusy);
                Text(writer, Level, session.Layers.Elevation.ToString());
                writer.PropertyName(nameof(settings.Opacity));
                writer.Write((int)Math.Round(settings.Opacity * CompanionSettings.Percent));
                Text(writer, nameof(session.Status), session.Status);
                Text(writer, nameof(session.EmptyMessage), session.EmptyMessage);
                Text(writer, nameof(session.Selected), session.Selected);
                string warning = "";
                if (Mod.DuplicateDetected)
                {
                    warning = DuplicateWarning.Get(session.UseChinese);
                }
                Text(writer, Warning, warning);

                writer.PropertyName(Local);
                writer.ArrayBegin((uint)session.VisibleEntries.Length);
                foreach (var item in session.VisibleEntries)
                {
                    WriteEntry(writer, item.RelativePath, item.DisplayLabel);
                }
                writer.ArrayEnd();

                writer.PropertyName(Online);
                writer.ArrayBegin((uint)session.OnlinePlans.Length);
                foreach (var item in session.OnlinePlans)
                {
                    WriteEntry(writer, item.Id, item.Title + " · " + item.AuthorLabel(session.UseChinese) + " · " + item.MapName);
                }
                writer.ArrayEnd();
            }

            /// <summary>本机和在线列表使用相同的两字段展示结构。</summary>
            private static void WriteEntry(IJsonWriter writer, string id, string label)
            {
                writer.TypeBegin(Entry);
                Text(writer, Id, id);
                Text(writer, Label, label);
                writer.TypeEnd();
            }

            /// <summary>写入开关值，保持 JSON 布尔类型。</summary>
            private static void Flag(IJsonWriter writer, string name, bool value)
            {
                writer.PropertyName(name);
                writer.Write(value);
            }

            /// <summary>文本通过原生写入器转义，允许方案标题包含引号和换行。</summary>
            private static void Text(IJsonWriter writer, string name, string value)
            {
                writer.PropertyName(name);
                writer.Write(value ?? "");
            }
        }
    }
}
