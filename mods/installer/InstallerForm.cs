using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace SkylinesMapPlanner.Installer
{
    /// <summary>
    /// 极简中文 Windows 图形安装界面：自动识别本机 CS1/CS2，一键离线安装或卸载伴侣 Mod。
    /// </summary>
    internal sealed class InstallerForm : Form
    {
        private const int FormWidth = 560;
        private const int FormHeight = 450;
        private const int PaddingPx = 22;

        private readonly CheckBox cs1Check;
        private readonly Label cs1StatusLabel;
        private readonly Label cs1PathLabel;
        private readonly CheckBox cs2Check;
        private readonly Label cs2StatusLabel;
        private readonly Label cs2PathLabel;
        private readonly TextBox logBox;
        private readonly Button installButton;
        private readonly Button uninstallButton;
        private readonly Button websiteButton;
        private readonly Button folderButton;

        internal InstallerForm()
        {
            Text = "城市规划图 · 伴侣 Mod 一键安装器 v" + ModInstallerCore.Version;
            ClientSize = new Size(FormWidth, FormHeight);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(248, 250, 252);
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular);

            var titleLabel = new Label();
            titleLabel.Text = "Skylines Map Planner 伴侣 Mod 一键安装器";
            titleLabel.Font = new Font("Microsoft YaHei UI", 13.5f, FontStyle.Bold);
            titleLabel.ForeColor = Color.FromArgb(15, 23, 42);
            titleLabel.AutoSize = true;
            titleLabel.Location = new Point(PaddingPx, 18);
            Controls.Add(titleLabel);

            var subtitleLabel = new Label();
            subtitleLabel.Text = "离线内置 v" + ModInstallerCore.Version + " 正式版组件，无需命令行，创意工坊上架前可一键装好 CS1 / CS2 伴侣 Mod。";
            subtitleLabel.ForeColor = Color.FromArgb(71, 85, 105);
            subtitleLabel.AutoSize = true;
            subtitleLabel.Location = new Point(PaddingPx, 48);
            Controls.Add(subtitleLabel);

            Panel cs1Card = CreateGameCard(82, out cs1Check, out cs1StatusLabel, out cs1PathLabel, "《城市：天际线》（Cities: Skylines I）");
            Controls.Add(cs1Card);

            Panel cs2Card = CreateGameCard(168, out cs2Check, out cs2StatusLabel, out cs2PathLabel, "《都市：天际线 II》（Cities: Skylines II）");
            Controls.Add(cs2Card);

            installButton = new Button();
            installButton.Text = "一键安装 / 更新选中 Mod";
            installButton.Size = new Size(210, 38);
            installButton.Location = new Point(PaddingPx, 258);
            installButton.BackColor = Color.FromArgb(16, 124, 65);
            installButton.ForeColor = Color.White;
            installButton.FlatStyle = FlatStyle.Flat;
            installButton.FlatAppearance.BorderSize = 0;
            installButton.Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold);
            installButton.Cursor = Cursors.Hand;
            installButton.Click += OnInstallClick;
            Controls.Add(installButton);

            uninstallButton = new Button();
            uninstallButton.Text = "卸载选中";
            uninstallButton.Size = new Size(96, 38);
            uninstallButton.Location = new Point(PaddingPx + 220, 258);
            uninstallButton.BackColor = Color.White;
            uninstallButton.ForeColor = Color.FromArgb(51, 65, 85);
            uninstallButton.FlatStyle = FlatStyle.Flat;
            uninstallButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            uninstallButton.Cursor = Cursors.Hand;
            uninstallButton.Click += OnUninstallClick;
            Controls.Add(uninstallButton);

            folderButton = new Button();
            folderButton.Text = "打开 Mod 目录";
            folderButton.Size = new Size(108, 38);
            folderButton.Location = new Point(PaddingPx + 326, 258);
            folderButton.BackColor = Color.White;
            folderButton.ForeColor = Color.FromArgb(51, 65, 85);
            folderButton.FlatStyle = FlatStyle.Flat;
            folderButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            folderButton.Cursor = Cursors.Hand;
            folderButton.Click += OnOpenFolderClick;
            Controls.Add(folderButton);

            websiteButton = new Button();
            websiteButton.Text = "打开官网";
            websiteButton.Size = new Size(74, 38);
            websiteButton.Location = new Point(PaddingPx + 444, 258);
            websiteButton.BackColor = Color.White;
            websiteButton.ForeColor = Color.FromArgb(15, 118, 110);
            websiteButton.FlatStyle = FlatStyle.Flat;
            websiteButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            websiteButton.Cursor = Cursors.Hand;
            websiteButton.Click += OnOpenWebsiteClick;
            Controls.Add(websiteButton);

            logBox = new TextBox();
            logBox.Multiline = true;
            logBox.ReadOnly = true;
            logBox.ScrollBars = ScrollBars.Vertical;
            logBox.Location = new Point(PaddingPx, 310);
            logBox.Size = new Size(FormWidth - PaddingPx * 2, 118);
            logBox.BackColor = Color.White;
            logBox.ForeColor = Color.FromArgb(30, 41, 59);
            logBox.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(logBox);

            RefreshStatus(true);
        }

        private Panel CreateGameCard(
            int top,
            out CheckBox checkBox,
            out Label statusLabel,
            out Label pathLabel,
            string title)
        {
            var card = new Panel();
            card.Location = new Point(PaddingPx, top);
            card.Size = new Size(FormWidth - PaddingPx * 2, 74);
            card.BackColor = Color.White;
            card.BorderStyle = BorderStyle.FixedSingle;

            checkBox = new CheckBox();
            checkBox.Text = title;
            checkBox.Font = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold);
            checkBox.ForeColor = Color.FromArgb(15, 23, 42);
            checkBox.AutoSize = true;
            checkBox.Location = new Point(12, 12);
            card.Controls.Add(checkBox);

            statusLabel = new Label();
            statusLabel.AutoSize = true;
            statusLabel.Location = new Point(350, 14);
            card.Controls.Add(statusLabel);

            pathLabel = new Label();
            pathLabel.AutoEllipsis = true;
            pathLabel.Size = new Size(FormWidth - PaddingPx * 2 - 28, 22);
            pathLabel.ForeColor = Color.FromArgb(100, 116, 139);
            pathLabel.Font = new Font("Consolas", 8.5f, FontStyle.Regular);
            pathLabel.Location = new Point(14, 42);
            card.Controls.Add(pathLabel);

            return card;
        }

        private void RefreshStatus(bool initializeChecks)
        {
            GameInstallStatus cs1 = ModInstallerCore.Inspect(GameTarget.Cs1, null);
            GameInstallStatus cs2 = ModInstallerCore.Inspect(GameTarget.Cs2, null);

            ApplyStatusToCard(cs1, cs1StatusLabel, cs1PathLabel);
            ApplyStatusToCard(cs2, cs2StatusLabel, cs2PathLabel);

            if (initializeChecks)
            {
                if (cs1.GameDataDetected || cs2.GameDataDetected)
                {
                    cs1Check.Checked = cs1.GameDataDetected;
                    cs2Check.Checked = cs2.GameDataDetected;
                }
                else
                {
                    // 两代数据目录都还没生成时默认全选，方便玩家提前预装。
                    cs1Check.Checked = true;
                    cs2Check.Checked = true;
                }

                AppendLog("就绪：已自动检测本机游戏目录。点击「一键安装 / 更新选中 Mod」即可完成安装。");
            }
        }

        private static void ApplyStatusToCard(GameInstallStatus status, Label statusLabel, Label pathLabel)
        {
            pathLabel.Text = status.ModDir;

            if (status.ModInstalled)
            {
                statusLabel.Text = "● 已安装（可覆盖更新）";
                statusLabel.ForeColor = Color.FromArgb(16, 124, 65);
                return;
            }

            if (status.GameDataDetected)
            {
                statusLabel.Text = "● 已检测到游戏";
                statusLabel.ForeColor = Color.FromArgb(2, 132, 199);
                return;
            }

            statusLabel.Text = "○ 未检测到（仍可预装）";
            statusLabel.ForeColor = Color.FromArgb(148, 163, 184);
        }

        private List<GameTarget> GetSelectedTargets()
        {
            var targets = new List<GameTarget>();
            if (cs1Check.Checked)
            {
                targets.Add(GameTarget.Cs1);
            }
            if (cs2Check.Checked)
            {
                targets.Add(GameTarget.Cs2);
            }
            return targets;
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            List<GameTarget> targets = GetSelectedTargets();
            if (targets.Count == 0)
            {
                MessageBox.Show(this, "请至少勾选一款游戏（CS1 或 CS2）。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            var summary = new StringBuilder();
            bool allOk = true;
            for (int i = 0; i < targets.Count; i++)
            {
                InstallActionResult res = ModInstallerCore.Install(targets[i], null);
                AppendLog(res.DisplayName + " -> " + res.Message);
                summary.AppendLine(res.DisplayName + "：" + res.Message);
                if (!res.Success)
                {
                    allOk = false;
                }
            }

            RefreshStatus(false);

            if (allOk)
            {
                summary.AppendLine();
                summary.AppendLine("CS1 请在「内容管理器 -> 模组」勾选启用后进图点右下角「规划图」；");
                summary.AppendLine("CS2 启动后按 Esc 打开「选项 -> 城市规划图」即可使用。");
                MessageBox.Show(this, summary.ToString(), "安装完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            MessageBox.Show(this, summary.ToString(), "安装遇到问题", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        private void OnUninstallClick(object sender, EventArgs e)
        {
            List<GameTarget> targets = GetSelectedTargets();
            if (targets.Count == 0)
            {
                MessageBox.Show(this, "请先勾选要卸载的游戏。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            for (int i = 0; i < targets.Count; i++)
            {
                InstallActionResult res = ModInstallerCore.Uninstall(targets[i], null);
                AppendLog(res.DisplayName + " -> " + res.Message);
            }

            RefreshStatus(false);
        }

        private void OnOpenFolderClick(object sender, EventArgs e)
        {
            GameTarget target = GameTarget.Cs2;
            if (cs1Check.Checked && !cs2Check.Checked)
            {
                target = GameTarget.Cs1;
            }

            GameInstallStatus status = ModInstallerCore.Inspect(target, null);
            string openPath = status.ModDir;
            if (!Directory.Exists(openPath))
            {
                string parent = Path.GetDirectoryName(openPath);
                if (!string.IsNullOrEmpty(parent))
                {
                    Directory.CreateDirectory(parent);
                    openPath = parent;
                }
            }

            Process.Start("explorer.exe", openPath);
        }

        private void OnOpenWebsiteClick(object sender, EventArgs e)
        {
            Process.Start(ModInstallerCore.WebsiteUrl);
        }

        private void AppendLog(string line)
        {
            if (logBox.TextLength > 0)
            {
                logBox.AppendText(Environment.NewLine);
            }
            logBox.AppendText(line);
        }
    }
}
