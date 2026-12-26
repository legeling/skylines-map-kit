using System;
using System.Collections.Generic;
using ColossalFramework.UI;
using SkylinesMapPlanner.Core;
using UnityEngine;

namespace SkylinesMapPlanner.CS1
{
    /// <summary>主画面直接创建原生控件，不依赖仅在选项菜单存在的模板对象。</summary>
    public sealed class PlanManagerPanel : UIPanel
    {
        private const float PanelWidth = 544f;
        private const float PanelHeight = 654f + Row + Gap;
        private const float InspectInterval = 0.08f;
        private const float BannerWidth = 680f;
        private const float BannerHeight = 36f;
        private const float BannerBottom = 144f;
        private const float LegendWidth = 74f;
        private const float LegendX = SiteX - Gap - LegendWidth;
        private const float FilterWidth = 158f;
        private const float FilterX = PanelWidth - Margin - FilterWidth;
        private const string LegendText =
            "层次   白双边＋横杠是高架（上层），实心宽带是地面\n" +
            "          纯虚线＋洞口杠是地下隧道（下层）\n" +
            "道路   橙色高速 · 黄色主干道 · 浅蓝次干道 · 白色支路\n" +
            "斜纹   绿住宅 · 蓝商业 · 紫办公 · 黄橙工业 · 深绿公园\n" +
            "轨交   粉色地铁 · 红色火车 · 青色电车，虚线走地下\n" +
            "标记   橙圆环是立交，白框是固定设施，红虚框表示放不下";
        private const string EnglishLegend =
            "Elevated: white rails and crossbars. Ground: solid band.\n" +
            "Tunnel: dashed lines with bars at both portals.\n" +
            "Orange highway · Yellow arterial · Blue collector · White local\n" +
            "Hatching: green homes · blue shops · purple offices\n" +
            "Yellow industry · Dark green parks · Orange ring: interchange\n" +
            "Pink metro · Red train · Cyan tram · Dashes: underground\n" +
            "Facilities: white outline fits, red dashes mean too little space.";
        private const float BottomMargin = 162f;
        private const float Margin = 16f;
        private const float Gap = 6f;
        private const float Top = 10f;
        private const float Row = 30f;
        private const float Content = PanelWidth - Margin * 2;
        private const float CloseWidth = 34f;
        private const float MasterWidth = 116f;
        private const float SiteWidth = 76f;
        private const float CloseX = PanelWidth - Margin - CloseWidth;
        private const float MasterX = CloseX - Gap - MasterWidth;
        private const float SiteX = MasterX - Gap - SiteWidth;
        private const float ExportTitleY = 48f;
        private const float ExportY = 70f;
        private const float SelectTitleY = 110f;
        private const float SelectY = 132f;
        private const float ListY = 168f;
        private const float ListHeight = 140f;
        private const float ListGutter = 16f;
        private const float ScrollWidth = 10f;
        private const int ScrollStep = 34;
        private const float LayerTitleY = 318f;
        private const float PresetY = 340f;
        private const float ElevationY = 376f;
        private const float PhaseY = ElevationY + Row + Gap;
        private const float LayerY = PhaseY + Row + Gap;
        private static readonly string[] PhaseNames =
        {
            "一期起步",
            "至二期",
            "至三期",
            "全部"
        };
        private const float OpacityY = 522f + Row + Gap;
        private const float SliderX = 112f;
        private const float SliderWidth = ValueX - SliderX - Margin;
        private const float ThumbSize = 18f;
        private const float ValueX = PanelWidth - ShortWidth;
        private const float StatusY = 560f + Row + Gap;
        private const float StatusHeight = 60f;
        private const float HintY = 624f + Row + Gap;
        private const float HeadingHeight = 22f;
        private const float TextScale = 0.88f;
        private const float HintScale = 0.79f;
        private const float TitleScale = 1.02f;
        private const int Columns = 2;
        private const int ShortActions = 3;
        private const float ShortWidth = 84f;
        private const float SearchWidth = Content - ShortActions * (ShortWidth + Gap);
        private const float SearchX = Margin + ShortWidth + Gap;
        private const float ImportX = SearchX + SearchWidth + Gap;
        private const float FolderX = ImportX + ShortWidth + Gap;
        private const int Presets = 4;
        private const float HalfWidth = (Content - Gap) / Columns;
        private const float ActionWidth = 158f;
        private const float PresetWidth = (Content - (Presets - 1) * Gap) / Presets;
        private const float ExportWidth = Content - ActionWidth - Gap;
        private const float Percent = 100f;
        internal const float SliderStep = 0.01f;
        private const string EnabledText = "规划图：开";
        private const string DisabledText = "规划图：关";
        private static readonly string[] LevelNames =
        {
            "全层",
            "地下",
            "地面",
            "高架"
        };
        private static readonly Color32 Active = new Color32(
            113,
            237,
            202,
            255);
        private static readonly Color32 Muted = new Color32(
            190,
            204,
            217,
            255);
        private static readonly string[] Names =
        {
            "分区与设施",
            "市内道路",
            "高速与立交",
            "公交与轨交",
            "地标与提示",
            "对齐参考格"
        };
        private static readonly KeyCode[] Keys =
        {
            KeyCode.Alpha1,
            KeyCode.Alpha2,
            KeyCode.Alpha3,
            KeyCode.Alpha4,
            KeyCode.Alpha5,
            KeyCode.G
        };

        private readonly UIButton[] switches = new UIButton[Names.Length];
        private readonly List<UIButton> rows = new List<UIButton>();
        private PlanSession session;
        private PlannerLauncherButton launcher;
        private readonly UIButton[] phases = new UIButton[PhaseNames.Length];
        private readonly UIButton[] levels = new UIButton[LevelNames.Length];
        private UIButton mapFilter;
        private UIButton legendToggle;
        private UILabel legend;
        private UILabel banner;
        private float nextInspect;
        private bool legendOpen;
        private UIButton site;
        private UIButton master;
        private UIButton export;
        private UIButton local;
        private UIButton search;
        private bool online;
        private bool opened;
        private bool opacityDirty;
        private UIScrollablePanel list;
        private UILabel status;
        private UILabel percentage;
        private UILabel empty;
        private Cs1MapExporter operation;
        internal string CurrentStatus { get { return session.Status; } }

        /// <summary>面板先完成布局再隐藏，入口由关卡独立托管并始终可点击。</summary>
        internal void Initialize(PlanSession current, PlannerLauncherButton entry)
        {
            session = current;
            launcher = entry;
            name = "SkylinesMapPlannerPanel";
            atlas = UIView.GetAView().defaultAtlas;
            backgroundSprite = "MenuPanel2";
            size = new Vector2(PanelWidth, PanelHeight);
            isInteractive = true;
            CreateBanner();
            Header();
            Sources();
            LayerControls();
            status = Label(
                StatusY,
                StatusHeight,
                "",
                HintScale);
            status.wordWrap = true;
            status.isInteractive = true;
            Label(
                HintY,
                HeadingHeight,
                "Ctrl+Shift 配合 M 面板 · H 显隐 · 0 全层 · 1–5 / G 图层",
                HintScale).textColor = Muted;
            Cs1Locale.Bind(this, RefreshLocale);
            Hide();
        }

        /// <summary>固定标题由语言事件更新，动态行和图例保留当前筛选，不触发磁盘扫描。</summary>
        private void RefreshLocale()
        {
            session.UseChinese = Cs1Locale.Chinese;
            launcher.RefreshLocale();
            site.tooltip = Cs1Locale.Text("在浏览器打开规划官网 ", "Open planner website: ") + OnlineGalleryClient.SiteOrigin;
            search.tooltip = Cs1Locale.Text(
                "只向官网发送地图名和游戏版本，点在线作品即可下载显示",
                "Only the map name and game version are sent. Click a plan to download and display it.");
            legend.text = Cs1Locale.Text(LegendText, EnglishLegend);
            bool restoreLegend = legendOpen;
            Populate();
            if (restoreLegend)
            {
                ToggleLegend();
            }
            banner.Hide();
        }

        private void Header()
        {
            UILabel title = Label(
                Top,
                Row,
                PlannerText.ChineseName,
                TitleScale);
            title.width = LegendX - Margin - Gap;
            UIDragHandle drag = AddUIComponent<UIDragHandle>();
            drag.target = this;
            drag.size = title.size;
            drag.relativePosition = title.relativePosition;
            drag.isInteractive = true;
            legendToggle = Button(
                this,
                "图例",
                LegendX,
                Top,
                LegendWidth,
                ToggleLegend);
            site = Button(
                this,
                "打开官网",
                SiteX,
                Top,
                SiteWidth,
                OpenWebsite);
            master = Button(
                this,
                EnabledText,
                MasterX,
                Top,
                MasterWidth,
                ToggleOverlay);
            Button(
                this,
                "×",
                CloseX,
                Top,
                CloseWidth,
                () => Hide());
        }

        /// <summary>直接拉起系统默认浏览器访问规划官网和图展广场。</summary>
        private void OpenWebsite()
        {
            Application.OpenURL(OnlineGalleryClient.SiteOrigin);
            session.Report(
                "已在浏览器打开官网：" + OnlineGalleryClient.SiteOrigin,
                "Opened website: " + OnlineGalleryClient.SiteOrigin);
            Sync();
        }

        /// <summary>收件箱启用原生滚轮导航，列表内容超过可见区域时显示滚动条。</summary>
        private void Sources()
        {
            Heading(ExportTitleY, "1   导出当前地图");
            export = Button(
                this,
                "导出地图并复制 AI 提示词",
                Margin,
                ExportY,
                ExportWidth,
                BeginExport);
            export.textColor = Active;
            Button(
                this,
                "打开工作目录",
                Margin + ExportWidth + Gap,
                ExportY,
                ActionWidth,
                OpenFolder);
            Heading(SelectTitleY, "2   选择规划直接显示");
            mapFilter = Button(
                this,
                "显示全部地图",
                FilterX,
                SelectTitleY,
                FilterWidth,
                ToggleMaps);
            mapFilter.height = HeadingHeight;
            local = Button(
                this,
                "本机规划",
                Margin,
                SelectY,
                ShortWidth,
                Refresh);
            search = Button(
                this,
                "搜当前地图在线规划",
                SearchX,
                SelectY,
                SearchWidth,
                SearchOnline);
            Button(
                this,
                "导入下载",
                ImportX,
                SelectY,
                ShortWidth,
                Import);
            Button(
                this,
                "打开目录",
                FolderX,
                SelectY,
                ShortWidth,
                OpenFolder);

            list = AddUIComponent<UIScrollablePanel>();
            list.atlas = atlas;
            list.backgroundSprite = "GenericPanel";
            list.size = new Vector2(Content - ListGutter, ListHeight);
            list.relativePosition = new Vector3(Margin, ListY);
            list.clipChildren = true;
            list.isInteractive = true;
            list.builtinKeyNavigation = true;
            list.scrollWheelDirection = UIOrientation.Vertical;
            list.scrollWheelAmount = ScrollStep;
            list.autoReset = false;
            list.verticalScrollbar = Scrollbar();

            empty = Label(
                ListY,
                ListHeight,
                "",
                TextScale);
            empty.width = list.width;
            empty.wordWrap = true;
            empty.textAlignment = UIHorizontalAlignment.Center;
            legend = Label(
                ListY,
                ListHeight,
                LegendText,
                HintScale);
            legend.backgroundSprite = "GenericPanel";
            legend.Hide();
        }

        /// <summary>图例只占列表所在区域，留出图层和高程按钮供玩家对照切换。</summary>
        private void ToggleLegend()
        {
            legendOpen = !legendOpen;
            ShowListOrLegend();
        }

        private void ShowListOrLegend()
        {
            legend.isVisible = legendOpen;
            list.isVisible = !legendOpen;
            list.verticalScrollbar.isVisible = !legendOpen && rows.Count * ScrollStep > ListHeight;
            empty.isVisible = !legendOpen && rows.Count == 0;
            legendToggle.text = Cs1Locale.Text("图例", "Legend");
            if (legendOpen)
            {
                legendToggle.text = Cs1Locale.Text("收起", "Close");
            }
        }

        private void ToggleMaps()
        {
            online = false;
            session.ShowAllMaps = !session.ShowAllMaps;
            Populate();
        }

        private UIScrollbar Scrollbar()
        {
            UIScrollbar bar = AddUIComponent<UIScrollbar>();
            bar.orientation = UIOrientation.Vertical;
            bar.size = new Vector2(ScrollWidth, ListHeight);
            bar.relativePosition = new Vector3(PanelWidth - Margin - ScrollWidth, ListY);
            bar.incrementAmount = ScrollStep;
            bar.autoHide = true;
            var track = bar.AddUIComponent<UISlicedSprite>();
            track.atlas = atlas;
            track.spriteName = "ScrollbarTrack";
            track.size = bar.size;
            track.relativePosition = Vector3.zero;
            var thumb = track.AddUIComponent<UISlicedSprite>();
            thumb.atlas = atlas;
            thumb.spriteName = "ScrollbarThumb";
            thumb.size = new Vector2(ScrollWidth, Row);
            bar.trackObject = track;
            bar.thumbObject = thumb;
            return bar;
        }

        private void LayerControls()
        {
            Heading(LayerTitleY, "3   快速开关图层");
            Preset(0, "全部显示", LayerPreset.All);
            Preset(1, "只看高速", LayerPreset.HighwaysOnly);
            Preset(2, "道路+分区", LayerPreset.RoadsAndZones);
            Preset(3, "只看公交", LayerPreset.TransitOnly);
            for (int i = 0; i < levels.Length; i++)
            {
                ElevationFilter level = (ElevationFilter)i;
                levels[i] = Button(
                    this,
                    LevelNames[i],
                    Margin + i * (PresetWidth + Gap),
                    ElevationY,
                    PresetWidth,
                    () => SetElevation(level));
            }
            for (int i = 0; i < phases.Length; i++)
            {
                int phase = i + MapPlan.FirstPhase;
                phases[i] = Button(
                    this,
                    PhaseNames[i],
                    Margin + i * (PresetWidth + Gap),
                    PhaseY,
                    PresetWidth,
                    () =>
                    {
                        session.SetVisiblePhase(phase);
                        Sync();
                    });
            }
            for (int i = 0; i < Names.Length; i++)
            {
                int index = i;
                switches[i] = Button(
                    this,
                    Names[i],
                    Margin + i % Columns * (HalfWidth + Gap),
                    LayerY + i / Columns * (Row + Gap),
                    HalfWidth,
                    () => ToggleLayer(index));
            }
            Label(
                OpacityY,
                Row,
                "透明度",
                TextScale).width = SliderX - Margin;
            percentage = Label(
                OpacityY,
                Row,
                "",
                TextScale);
            percentage.width = PanelWidth - ValueX - Margin;
            percentage.relativePosition = new Vector3(ValueX, OpacityY);

            UISlider slider = AddUIComponent<UISlider>();
            slider.atlas = atlas;
            slider.backgroundSprite = "ScrollbarTrack";
            slider.orientation = UIOrientation.Horizontal;
            slider.size = new Vector2(SliderWidth, ThumbSize);
            slider.relativePosition = new Vector3(SliderX, OpacityY + (Row - ThumbSize) / 2);
            slider.isInteractive = true;
            slider.minValue = LayerVisibility.MinOpacity;
            slider.maxValue = LayerVisibility.MaxOpacity;
            slider.stepSize = SliderStep;
            var thumb = slider.AddUIComponent<UISprite>();
            thumb.atlas = atlas;
            thumb.spriteName = "SliderBudget";
            thumb.size = new Vector2(ThumbSize, ThumbSize);
            thumb.isInteractive = false;
            slider.thumbObject = thumb;
            slider.value = session.Layers.Opacity;
            slider.eventValueChanged += (sender, value) =>
            {
                // 拖动期间仅实时刷新百分比，松开鼠标后再重建几何，避免大规划在老 Mono 下掉帧。
                session.Layers.Opacity = value;
                opacityDirty = true;
                ShowOpacity();
            };
        }

        private void Preset(int index, string caption, LayerPreset preset)
        {
            Button(
                this,
                caption,
                Margin + index * (PresetWidth + Gap),
                PresetY,
                PresetWidth,
                () =>
                {
                    session.ApplyPreset(preset);
                    Sync();
                });
        }

        private void Heading(float top, string caption)
        {
            Label(
                top,
                HeadingHeight,
                caption,
                TextScale).textColor = Active;
        }

        private UILabel Label(
            float top,
            float height,
            string caption,
            float scale)
        {
            UILabel label = AddUIComponent<UILabel>();
            label.atlas = atlas;
            label.font = UIView.GetAView().defaultFont;
            label.autoSize = false;
            label.isInteractive = false;
            label.size = new Vector2(Content, height);
            label.relativePosition = new Vector3(Margin, top);
            label.textScale = scale;
            label.textColor = Color.white;
            label.verticalAlignment = UIVerticalAlignment.Middle;
            label.text = caption;
            return label;
        }

        /// <summary>入口和面板按钮共用原生字体与所有鼠标状态，选项菜单关闭后仍能独立绘制。</summary>
        internal static void Style(UIButton button)
        {
            UIView view = UIView.GetAView();
            button.atlas = view.defaultAtlas;
            button.font = view.defaultFont;
            button.autoSize = false;
            button.isInteractive = true;
            button.normalBgSprite = "ButtonMenu";
            button.hoveredBgSprite = "ButtonMenuHovered";
            button.focusedBgSprite = "ButtonMenu";
            button.pressedBgSprite = "ButtonMenuPressed";
            button.disabledBgSprite = "ButtonMenuDisabled";
            button.textColor = Color.white;
            button.hoveredTextColor = Color.white;
            button.focusedTextColor = Color.white;
            button.pressedTextColor = Active;
            button.textScale = TextScale;
            button.horizontalAlignment = UIHorizontalAlignment.Center;
            button.verticalAlignment = UIVerticalAlignment.Middle;
        }

        private static UIButton Button(
            UIComponent parent,
            string caption,
            float x,
            float y,
            float width,
            Action action)
        {
            var button = parent.AddUIComponent<UIButton>();
            Style(button);
            button.size = new Vector2(width, Row);
            button.relativePosition = new Vector3(x, y);
            button.text = caption;
            button.eventClicked += (sender, p) =>
            {
                if ((p.buttons & UIMouseButton.Left) != 0)
                {
                    action();
                    p.Use();
                }
            };
            return button;
        }

        /// <summary>重建列表前移除旧行，避免延迟销毁期间重叠命中；图层变化不会重扫磁盘。</summary>
        private void Populate()
        {
            legendOpen = false;
            mapFilter.text = Cs1Locale.Text("显示全部地图", "Show all maps");
            if (session.ShowAllMaps)
            {
                mapFilter.text = Cs1Locale.Text("只看当前地图", "This map only");
            }
            list.scrollPosition = Vector2.zero;
            foreach (UIButton row in rows)
            {
                list.RemoveUIComponent(row);
                Destroy(row.gameObject);
            }
            rows.Clear();
            local.textColor = Active;
            search.textColor = Color.white;
            search.isEnabled = !session.OnlineBusy;
            if (online)
            {
                local.textColor = Color.white;
                search.textColor = Active;
                empty.text = session.Status;
                foreach (OnlinePlanSummary item in session.OnlinePlans)
                {
                    string id = item.Id;
                    string title = Cs1Locale.Text("[在线] ", "[Online] ") + item.Title + " · " + item.AuthorLabel(session.UseChinese);
                    var row = AddRow(title, () => Download(id));
                    row.tooltip = title + "\n" + item.MapName + "\n" + item.Summary;
                    row.isEnabled = !session.OnlineBusy;
                }
            }
            else
            {
                empty.text = session.EmptyMessage;
                foreach (PlanEntry entry in session.VisibleEntries)
                {
                    string path = entry.RelativePath;
                    UIButton row = AddRow(entry.DisplayLabel, () => Select(path));
                    row.tooltip = entry.DisplayLabel + "\n" + path;
                }
            }
            ShowListOrLegend();
            Highlight();
            Sync();
        }

        private UIButton AddRow(string title, Action select)
        {
            UIButton row = Button(
                list,
                title,
                0,
                rows.Count * ScrollStep,
                list.width,
                select);
            rows.Add(row);
            return row;
        }

        private void Highlight()
        {
            if (online)
            {
                return;
            }
            for (int i = 0; i < rows.Count; i++)
            {
                UIButton row = rows[i];
                row.normalBgSprite = "ButtonMenu";
                row.focusedBgSprite = "ButtonMenu";
                row.textColor = row.focusedTextColor = Color.white;
                if (session.Selected == session.VisibleEntries[i].RelativePath)
                {
                    row.normalBgSprite = row.focusedBgSprite = "ButtonMenuHovered";
                    row.textColor = row.focusedTextColor = Active;
                }
            }
        }

        private void Select(string path)
        {
            session.Select(path);
            Highlight();
            Sync();
        }

        /// <summary>目录切换后沿用图层偏好，但清空上个目录的选中行，取消旧路径的测绘回调。</summary>
        /// <exception cref="System.IO.IOException">新目录不可读时保留原列表。</exception>
        internal void ChangeWorkspace(PlanStorage next)
        {
            session.ChangeWorkspace(next);
            Shutdown();
            export.isEnabled = true;
            online = false;
            Populate();
        }

        internal void OpenFolder()
        {
            session.OpenFolder();
            Sync();
        }

        /// <summary>从面板和选项页共用导入流程，成功时立即显示当前地图优先的图纸。</summary>
        internal void Import()
        {
            online = false;
            session.Import();
            Populate();
        }

        /// <summary>只有主动搜索才发送地图名，打开面板或刷新本机列表均不联网。</summary>
        private void SearchOnline()
        {
            online = true;
            session.StartOnlineSearch(Cs1MapExporter.CurrentName());
            Populate();
        }

        private void Download(string id)
        {
            session.StartOnlineImport(id);
            search.isEnabled = !session.OnlineBusy;
            foreach (UIButton row in rows)
            {
                row.isEnabled = !session.OnlineBusy;
            }
            Sync();
        }

        private void Refresh()
        {
            online = false;
            session.Refresh();
            Populate();
        }

        /// <summary>同一关卡只允许一个测绘操作运行，避免重复占用模拟线程。</summary>
        private void BeginExport()
        {
            if (operation != null)
            {
                return;
            }
            try
            {
                operation = new Cs1MapExporter();
                operation.Start(session.Storage);
                export.isEnabled = false;
                session.Report("正在导出当前地图…", "Exporting the current map…");
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                operation = null;
                var error = PlannerText.Error(ex);
                session.Report("无法导出：" + error.Get(true), "Export failed. " + error.Get(false));
            }
            Sync();
        }

        /// <summary>退出时让尚未执行或仍在采样的模拟任务停止处理本存档。</summary>
        internal void Shutdown()
        {
            if (operation != null)
            {
                operation.Cancel();
                operation = null;
            }
        }

        /// <summary>面板和地面线条分别控制，关闭窗口不会清除选中的规划。</summary>
        internal void TogglePanel()
        {
            if (isVisible)
            {
                Hide();
                return;
            }
            Vector2 bounds = UIView.GetAView().GetScreenResolution();
            Vector3 position = relativePosition;
            if (!opened)
            {
                position.x = bounds.x - PanelWidth - PlannerLauncherButton.RightMargin;
                position.y = bounds.y - PanelHeight - BottomMargin;
                opened = true;
            }
            relativePosition = new Vector3(
                Mathf.Clamp(position.x, 0, Mathf.Max(0, bounds.x - width)),
                Mathf.Clamp(position.y, 0, Mathf.Max(0, bounds.y - height)));
            Show();
            BringToFront();
            // 面板关闭期间导出也会完成，重开时保留含绝对路径的结果提示。
            session.Refresh(updateStatus: false);
            Populate();
        }

        /// <summary>右键入口、面板按钮和快捷键共享同一套总开关状态。</summary>
        internal void ToggleOverlay()
        {
            session.ToggleVisible();
            Sync();
        }

        private void ToggleLayer(int index)
        {
            var layers = session.Layers;
            switch (Keys[index])
            {
                case KeyCode.Alpha1: layers.Zones = !layers.Zones; break;
                case KeyCode.Alpha2: layers.Arterials = !layers.Arterials; break;
                case KeyCode.Alpha3: layers.Highways = !layers.Highways; break;
                case KeyCode.Alpha4: layers.Transit = !layers.Transit; break;
                case KeyCode.Alpha5: layers.Notes = !layers.Notes; break;
                case KeyCode.G: layers.ShowCalibration = !layers.ShowCalibration; break;
            }
            session.Rebuild();
            Sync();
        }

        private void ShowOpacity()
        {
            percentage.text = Mathf.RoundToInt(session.Layers.Opacity * Percent) + "%";
        }

        private void Check(KeyCode key, bool active)
        {
            int index = Array.IndexOf(Keys, key);
            if (active)
            {
                switches[index].text = "[✓] " + Cs1Locale.Caption(Names[index]);
                switches[index].textColor = Active;
            }
            else
            {
                switches[index].text = "[  ] " + Cs1Locale.Caption(Names[index]);
                switches[index].textColor = Muted;
            }
        }

        private void SetElevation(ElevationFilter level)
        {
            session.SetElevation(level);
            Sync();
        }

        private void Sync()
        {
            var layers = session.Layers;
            string caption = Cs1Locale.Text(DisabledText, "Overlay: Off");
            Color32 color = Muted;
            if (layers.Visible)
            {
                caption = Cs1Locale.Text(EnabledText, "Overlay: On");
                color = Active;
            }
            master.text = caption;
            launcher.textColor = master.textColor = color;
            foreach (UIButton button in levels)
            {
                button.textColor = button.focusedTextColor = button.hoveredTextColor = Muted;
            }
            int through = session.VisiblePhase;
            if (through == MapPlan.AllPhases)
            {
                through = MapPlan.LastPhase;
            }
            for (int i = 0; i < phases.Length; i++)
            {
                UIButton phase = phases[i];
                phase.isEnabled = session.HasPhasing;
                phase.tooltip = "";
                if (!phase.isEnabled)
                {
                    phase.tooltip = Cs1Locale.Text("本方案未分期", "No construction phases in this plan");
                }
                Color32 ink = Muted;
                if (phase.isEnabled && through == i + MapPlan.FirstPhase)
                {
                    ink = Active;
                }
                phase.textColor = phase.focusedTextColor = phase.hoveredTextColor = ink;
            }
            UIButton selected = levels[(int)layers.Elevation];
            selected.textColor = selected.focusedTextColor = selected.hoveredTextColor = Active;
            Check(KeyCode.Alpha1, layers.Zones);
            Check(KeyCode.Alpha2, layers.Arterials);
            Check(KeyCode.Alpha3, layers.Highways);
            Check(KeyCode.Alpha4, layers.Transit);
            Check(KeyCode.Alpha5, layers.Notes);
            Check(KeyCode.G, layers.ShowCalibration);
            ShowOpacity();
            status.text = session.Status;
            status.tooltip = session.Status;
        }

        /// <summary>提示条独立挂载到视图，收起主面板仍能识别，且不拦截游戏鼠标。</summary>
        private void CreateBanner()
        {
            UIView view = UIView.GetAView();
            banner = (UILabel)view.AddUIComponent(typeof(UILabel));
            banner.name = "PlannerInspectBanner";
            banner.atlas = view.defaultAtlas;
            banner.font = view.defaultFont;
            banner.autoSize = false;
            banner.isInteractive = false;
            banner.backgroundSprite = "MenuPanel2";
            banner.textAlignment = UIHorizontalAlignment.Center;
            banner.verticalAlignment = UIVerticalAlignment.Middle;
            banner.textColor = Color.white;
            banner.textScale = TextScale;
            banner.Hide();
        }

        /// <summary>仅关卡卸载时销毁独立提示条，切换工作目录仍复用。</summary>
        internal void ReleaseBanner()
        {
            if (banner != null)
            {
                banner.Hide();
                Destroy(banner.gameObject);
                banner = null;
            }
        }

        /// <summary>用游戏公开的地形射线求交。按真实时间节流，暂停施工时仍能查看说明。</summary>
        private void Inspect()
        {
            OverlayScene scene = session.Scene;
            if (scene == null || !session.Layers.Visible || string.IsNullOrEmpty(session.Selected))
            {
                if (banner.isVisible)
                {
                    banner.Hide();
                }
                return;
            }
            float now = Time.realtimeSinceStartup;
            if (now < nextInspect)
            {
                return;
            }
            nextInspect = now + InspectInterval;
            Camera camera = Camera.main;
            if (UIView.IsInsideUI() || camera == null)
            {
                banner.Hide();
                return;
            }
            Ray ray = camera.ScreenPointToRay(Input.mousePosition);
            var segment = new ColossalFramework.Math.Segment3(ray.origin, ray.GetPoint(camera.farClipPlane));
            if (!TerrainManager.instance.RayCast(segment, out Vector3 hit))
            {
                banner.Hide();
                return;
            }
            string text = scene.Inspector.DescribeAt(new WorldXZ(hit.x, hit.z), session.UseChinese);
            if (text.Length == 0)
            {
                banner.Hide();
                return;
            }
            Vector2 bounds = UIView.GetAView().GetScreenResolution();
            float available = Mathf.Min(BannerWidth, bounds.x);
            banner.size = new Vector2(available, BannerHeight);
            banner.relativePosition = new Vector3((bounds.x - available) / 2, Mathf.Max(0, bounds.y - BannerBottom));
            if (banner.text != text)
            {
                banner.text = text;
            }
            if (!banner.isVisible)
            {
                banner.Show();
            }
        }

        /// <summary>由常驻管理器转发更新，面板隐藏时快捷键和测绘结果仍然生效。</summary>
        internal void Tick()
        {
            if (opacityDirty && !Input.GetMouseButton(0))
            {
                opacityDirty = false;
                session.Rebuild();
            }
            if (session.Update())
            {
                if (session.OnlineImported)
                {
                    online = false;
                }
                Populate();
            }
            if (operation != null && operation.Finish(session))
            {
                operation = null;
                export.isEnabled = true;
                Sync();
            }
            Inspect();
            if (!(Input.GetKey(KeyCode.LeftControl) || Input.GetKey(KeyCode.RightControl))
                || !(Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift)))
            {
                return;
            }
            if (Input.GetKeyDown(KeyCode.Alpha0) || Input.GetKeyDown(KeyCode.Keypad0))
            {
                SetElevation(ElevationFilter.All);
            }
            if (Input.GetKeyDown(KeyCode.M))
            {
                TogglePanel();
            }
            if (Input.GetKeyDown(KeyCode.H))
            {
                ToggleOverlay();
            }
            for (int i = 0; i < Keys.Length; i++)
            {
                if (Input.GetKeyDown(Keys[i]))
                {
                    ToggleLayer(i);
                }
            }
        }
    }
}
