using ColossalFramework.UI;
using UnityEngine;

namespace SkylinesMapPlanner.CS1
{
    /// <summary>独立挂在 UIView 的常驻按钮，面板关闭和地面图层隐藏都不影响入口。</summary>
    public sealed class PlannerLauncherButton : UIButton
    {
        private const string PositionX = "SkylinesMapPlanner.LauncherV2X";
        private const string PositionY = "SkylinesMapPlanner.LauncherV2Y";
        internal const float RightMargin = 20f;
        private const float BottomMargin = 118f;
        private const float ButtonWidth = 108f;
        private const float ButtonHeight = 34f;
        private const float DragThresholdPx = 6f;
        private const int LeftMouse = 0;

        private PlanManagerPanel panel;
        private Vector2 startMouse;
        private Vector3 startButton;
        private bool pressed;
        private bool moved;
        private bool initialized;

        /// <summary>设置原生字体、图集和鼠标掩码，首次进入关卡就能看到入口。</summary>
        internal void Initialize(PlanManagerPanel owner)
        {
            panel = owner;
            name = "SkylinesMapPlannerLauncher";
            PlanManagerPanel.Style(this);
            buttonsMask = UIMouseButton.Left | UIMouseButton.Right;
            size = new Vector2(ButtonWidth, ButtonHeight);
            RefreshLocale();
            initialized = true;
            Restore();
            SetShown(SkylinesMapPlannerMod.ShowLauncher);
        }

        /// <summary>文字保持简短，显示状态由颜色和面板总开关表达。</summary>
        internal void RefreshLocale()
        {
            text = Cs1Locale.Text("规划图", "Planner");
            tooltip = Cs1Locale.Text(
                "左键打开天际线规划器面板，右键隐藏或显示地面线条，拖拽可移动位置",
                "Left-click to open Skylines Map Planner. Right-click to toggle the overlay. Drag to move.");
        }

        internal void SetShown(bool shown)
        {
            pressed = false;
            isVisible = shown;
            if (shown)
            {
                Restore();
                BringToFront();
            }
        }

        /// <summary>设置页即使在主菜单也能重置，下次进图自动回到右下角。</summary>
        internal static void ResetPosition()
        {
            PlayerPrefs.DeleteKey(PositionX);
            PlayerPrefs.DeleteKey(PositionY);
            PlayerPrefs.Save();
            if (CompanionLoading.Launcher != null)
            {
                CompanionLoading.Launcher.Restore();
            }
        }

        private void Restore()
        {
            // V2 不读取旧左侧坐标。只有实际拖动后才存绝对位置，默认位置始终跟随分辨率。
            Vector2 bounds = UIView.GetAView().GetScreenResolution();
            Place(
                PlayerPrefs.GetFloat(PositionX, bounds.x - ButtonWidth - RightMargin),
                PlayerPrefs.GetFloat(PositionY, bounds.y - ButtonHeight - BottomMargin));
        }

        private void Place(float x, float y)
        {
            Vector2 bounds = UIView.GetAView().GetScreenResolution();
            relativePosition = new Vector3(
                Mathf.Clamp(x, 0, Mathf.Max(0, bounds.x - width)),
                Mathf.Clamp(y, 0, Mathf.Max(0, bounds.y - height)));
        }

        /// <summary>切换分辨率后旧位置可能在画面外，按新的 UI 尺寸重新约束。</summary>
        protected override void OnResolutionChanged(Vector2 previousResolution, Vector2 currentResolution)
        {
            base.OnResolutionChanged(previousResolution, currentResolution);
            if (initialized)
            {
                Restore();
            }
        }

        /// <summary>重新显示入口时复核坐标，避免切换显示器后找不到按钮。</summary>
        protected override void OnVisibilityChanged()
        {
            base.OnVisibilityChanged();
            if (initialized && isVisible)
            {
                Restore();
            }
        }

        /// <summary>左键按下只记录起点，拖动结束时不能再触发开关。</summary>
        protected override void OnMouseDown(UIMouseEventParameter p)
        {
            base.OnMouseDown(p);
            if ((p.buttons & UIMouseButton.Right) != 0)
            {
                panel.ToggleOverlay();
                p.Use();
                return;
            }
            if ((p.buttons & UIMouseButton.Left) != 0)
            {
                pressed = true;
                moved = false;
                startMouse = Input.mousePosition;
                startButton = relativePosition;
                p.Use();
            }
        }

        /// <summary>轮询已按下的鼠标，指针越出按钮仍可拖动。阈值用屏幕像素，位置用 UI 单位。</summary>
        public override void Update()
        {
            base.Update();
            if (!pressed)
            {
                return;
            }
            Vector2 delta = (Vector2)Input.mousePosition - startMouse;
            if (delta.sqrMagnitude > DragThresholdPx * DragThresholdPx)
            {
                moved = true;
            }
            if (moved)
            {
                Vector2 bounds = UIView.GetAView().GetScreenResolution();
                Place(
                    startButton.x + delta.x * bounds.x / Screen.width,
                    startButton.y - delta.y * bounds.y / Screen.height);
            }
            if (Input.GetMouseButton(LeftMouse))
            {
                return;
            }
            pressed = false;
            if (moved)
            {
                PlayerPrefs.SetFloat(PositionX, relativePosition.x);
                PlayerPrefs.SetFloat(PositionY, relativePosition.y);
                PlayerPrefs.Save();
                return;
            }
            panel.TogglePanel();
        }
    }
}
