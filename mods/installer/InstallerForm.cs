using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace SkylinesMapPlanner.Installer
{
    /// <summary>
    /// 轻量中文 Windows Mod 管理器界面：
    /// 自动识别本机 CS1/CS2 与已安装版本，支持联网检查 GitHub 最新版本、在线更新、离线安装、卸载与目录直达。
    /// </summary>
    internal sealed class InstallerForm : Form
    {
        private const int FormWidth = 600;
        private const int FormHeight = 500;
        private const int PaddingPx = 22;

        private readonly Label updateBannerLabel;
        private readonly Button checkUpdateButton;
        private readonly Button openReleaseButton;
        private readonly CheckBox cs1Check;
        private readonly Label cs1StatusLabel;
        private readonly Label cs1PathLabel;
        private readonly CheckBox cs2Check;
        private readonly Label cs2StatusLabel;
        private readonly Label cs2PathLabel;
        private readonly TextBox logBox;
        private readonly Button installButton;
        private readonly Button uninstallButton;
        private readonly Button modFolderButton;
        private readonly Button workspaceButton;
        private readonly Button websiteButton;

        private ReleaseInfo latestRelease;
        private bool isBusy;

        internal InstallerForm()
        {
            Text = "天际线规划器 · Mod 管理器 v" + ModInstallerCore.Version;
            ClientSize = new Size(FormWidth, FormHeight);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(248, 250, 252);
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular);

            var titleLabel = new Label();
            titleLabel.Text = "天际线规划器 · Mod 管理器";
            titleLabel.Font = new Font("Microsoft YaHei UI", 13.5f, FontStyle.Bold);
            titleLabel.ForeColor = Color.FromArgb(15, 23, 42);
            titleLabel.AutoSize = true;
            titleLabel.Location = new Point(PaddingPx, 16);
            Controls.Add(titleLabel);

            var versionTag = new Label();
            versionTag.Text = "本地内置 v" + ModInstallerCore.Version;
            versionTag.ForeColor = Color.FromArgb(100, 116, 139);
            versionTag.AutoSize = true;
            versionTag.Location = new Point(PaddingPx + 242, 22);
            Controls.Add(versionTag);

            // 顶部更新状态栏：显示线上最新版本检查结果，方便随时一键检查或在线拉取新版。
            var updateBar = new Panel();
            updateBar.Location = new Point(PaddingPx, 52);
            updateBar.Size = new Size(FormWidth - PaddingPx * 2, 42);
            updateBar.BackColor = Color.FromArgb(241, 245, 249);
            updateBar.BorderStyle = BorderStyle.FixedSingle;

            updateBannerLabel = new Label();
            updateBannerLabel.Text = "正在检查线上最新版本…";
            updateBannerLabel.ForeColor = Color.FromArgb(51, 65, 85);
            updateBannerLabel.AutoEllipsis = true;
            updateBannerLabel.Size = new Size(340, 22);
            updateBannerLabel.Location = new Point(10, 10);
            updateBar.Controls.Add(updateBannerLabel);

            checkUpdateButton = new Button();
            checkUpdateButton.Text = "检查更新";
            checkUpdateButton.Size = new Size(84, 28);
            checkUpdateButton.Location = new Point(362, 6);
            checkUpdateButton.BackColor = Color.White;
            checkUpdateButton.ForeColor = Color.FromArgb(15, 23, 42);
            checkUpdateButton.FlatStyle = FlatStyle.Flat;
            checkUpdateButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            checkUpdateButton.Cursor = Cursors.Hand;
            checkUpdateButton.Click += OnCheckUpdateClick;
            updateBar.Controls.Add(checkUpdateButton);

            openReleaseButton = new Button();
            openReleaseButton.Text = "发布页";
            openReleaseButton.Size = new Size(84, 28);
            openReleaseButton.Location = new Point(456, 6);
            openReleaseButton.BackColor = Color.White;
            openReleaseButton.ForeColor = Color.FromArgb(15, 118, 110);
            openReleaseButton.FlatStyle = FlatStyle.Flat;
            openReleaseButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            openReleaseButton.Cursor = Cursors.Hand;
            openReleaseButton.Click += OnOpenReleaseClick;
            updateBar.Controls.Add(openReleaseButton);

            Controls.Add(updateBar);

            Panel cs1Card = CreateGameCard(108, out cs1Check, out cs1StatusLabel, out cs1PathLabel, "《城市：天际线》（Cities: Skylines I）");
            Controls.Add(cs1Card);

            Panel cs2Card = CreateGameCard(196, out cs2Check, out cs2StatusLabel, out cs2PathLabel, "《都市：天际线 II》（Cities: Skylines II）");
            Controls.Add(cs2Card);

            installButton = new Button();
            installButton.Text = "安装 / 更新选中 Mod";
            installButton.Size = new Size(192, 38);
            installButton.Location = new Point(PaddingPx, 286);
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
            uninstallButton.Size = new Size(82, 38);
            uninstallButton.Location = new Point(PaddingPx + 200, 286);
            uninstallButton.BackColor = Color.White;
            uninstallButton.ForeColor = Color.FromArgb(51, 65, 85);
            uninstallButton.FlatStyle = FlatStyle.Flat;
            uninstallButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            uninstallButton.Cursor = Cursors.Hand;
            uninstallButton.Click += OnUninstallClick;
            Controls.Add(uninstallButton);

            modFolderButton = new Button();
            modFolderButton.Text = "Mod 目录";
            modFolderButton.Size = new Size(88, 38);
            modFolderButton.Location = new Point(PaddingPx + 290, 286);
            modFolderButton.BackColor = Color.White;
            modFolderButton.ForeColor = Color.FromArgb(51, 65, 85);
            modFolderButton.FlatStyle = FlatStyle.Flat;
            modFolderButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            modFolderButton.Cursor = Cursors.Hand;
            modFolderButton.Click += OnOpenModFolderClick;
            Controls.Add(modFolderButton);

            workspaceButton = new Button();
            workspaceButton.Text = "规划目录";
            workspaceButton.Size = new Size(88, 38);
            workspaceButton.Location = new Point(PaddingPx + 386, 286);
            workspaceButton.BackColor = Color.White;
            workspaceButton.ForeColor = Color.FromArgb(51, 65, 85);
            workspaceButton.FlatStyle = FlatStyle.Flat;
            workspaceButton.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            workspaceButton.Cursor = Cursors.Hand;
            workspaceButton.Click += OnOpenWorkspaceClick;
            Controls.Add(workspaceButton);

            websiteButton = new Button();
            websiteButton.Text = "官网";
            websiteButton.Size = new Size(74, 38);
            websiteButton.Location = new Point(PaddingPx + 482, 286);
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
            logBox.Location = new Point(PaddingPx, 338);
            logBox.Size = new Size(FormWidth - PaddingPx * 2, 140);
            logBox.BackColor = Color.White;
            logBox.ForeColor = Color.FromArgb(30, 41, 59);
            logBox.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(logBox);

            RefreshStatus(true);
            Shown += OnFormShown;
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
            card.Size = new Size(FormWidth - PaddingPx * 2, 76);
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
            statusLabel.Location = new Point(328, 14);
            card.Controls.Add(statusLabel);

            pathLabel = new Label();
            pathLabel.AutoEllipsis = true;
            pathLabel.Size = new Size(FormWidth - PaddingPx * 2 - 28, 22);
            pathLabel.ForeColor = Color.FromArgb(100, 116, 139);
            pathLabel.Font = new Font("Consolas", 8.5f, FontStyle.Regular);
            pathLabel.Location = new Point(14, 44);
            card.Controls.Add(pathLabel);

            return card;
        }

        private void OnFormShown(object sender, EventArgs e)
        {
            // 启动后后台静默检查更新，不阻塞玩家直接离线安装。
            StartUpdateCheckAsync(false);
        }

        private void OnCheckUpdateClick(object sender, EventArgs e)
        {
            StartUpdateCheckAsync(true);
        }

        private async void StartUpdateCheckAsync(bool userTriggered)
        {
            if (isBusy)
            {
                return;
            }

            checkUpdateButton.Enabled = false;
            updateBannerLabel.Text = "正在连接 GitHub 检查最新版本…";
            updateBannerLabel.ForeColor = Color.FromArgb(51, 65, 85);

            UpdateCheckResult check = await Task.Run(() => ReleaseUpdater.CheckLatestRelease());
            if (IsDisposed)
            {
                return;
            }

            checkUpdateButton.Enabled = true;

            if (!check.Success || check.Release == null)
            {
                updateBannerLabel.Text = "离线模式：当前内置 v" + ModInstallerCore.Version + "（未连上更新源）";
                updateBannerLabel.ForeColor = Color.FromArgb(100, 116, 139);
                if (userTriggered)
                {
                    AppendLog(check.ErrorMessage);
                }
                return;
            }

            latestRelease = check.Release;
            int cmpSelf = ReleaseUpdater.CompareVersions(latestRelease.VersionText, ModInstallerCore.Version);
            if (cmpSelf > 0)
            {
                updateBannerLabel.Text = "发现线上新版 v" + latestRelease.VersionText + "（点击下方按钮可直接在线更新）";
                updateBannerLabel.ForeColor = Color.FromArgb(194, 65, 12);
                installButton.Text = "在线更新到 v" + latestRelease.VersionText;
                AppendLog("检测到线上最新版本 v" + latestRelease.VersionText + "，点击安装按钮将直接拉取最新 Mod 覆盖更新。");
            }
            else
            {
                updateBannerLabel.Text = "线上最新版本：v" + latestRelease.VersionText + "（当前已是最新）";
                updateBannerLabel.ForeColor = Color.FromArgb(16, 124, 65);
                installButton.Text = "安装 / 更新选中 Mod";
                if (userTriggered)
                {
                    AppendLog("检查更新完成：线上最新版本为 v" + latestRelease.VersionText + "，当前已是最新。");
                }
            }

            RefreshStatus(false);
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
                    // 已通过官方平台订阅时默认取消勾选本地安装，避免双份冲突。
                    cs1Check.Checked = cs1.GameDataDetected && !cs1.WorkshopInstalled;
                    cs2Check.Checked = cs2.GameDataDetected && !cs2.WorkshopInstalled;
                }
                else
                {
                    // 两代数据目录都还没生成时默认全选，方便玩家提前预装。
                    cs1Check.Checked = !cs1.WorkshopInstalled;
                    cs2Check.Checked = !cs2.WorkshopInstalled;
                }

                AppendLog("就绪：已检测本机游戏与已安装 Mod 版本。无网络时也可直接离线安装 v" + ModInstallerCore.Version + "。");
                if (cs1.WorkshopInstalled && cs1.ModInstalled)
                {
                    AppendLog("警告：检测到 CS1 同时存在 Steam 创意工坊版与本地目录副本，建议勾选 CS1 后点「卸载选中」清理本地副本，避免双份加载冲突。");
                }
                else if (cs1.WorkshopInstalled)
                {
                    AppendLog("提示：CS1 已通过 Steam 创意工坊订阅（ID " + ModInstallerCore.Cs1WorkshopItemId + "），将由 Steam 自动更新，无需再安装本地副本。");
                }
                if (cs2.WorkshopInstalled && cs2.ModInstalled)
                {
                    AppendLog("警告：检测到 CS2 同时存在 Paradox Mods 订阅版与本地 Mods 副本！CS2 会优先加载本地旧版并跳过订阅版，请勾选 CS2 后点「卸载选中」清理本地副本。");
                }
                else if (cs2.WorkshopInstalled)
                {
                    AppendLog("提示：CS2 已通过 Paradox Mods 订阅（ID " + ModInstallerCore.Cs2ParadoxModId + "），将由平台自动更新，无需再安装本地副本。");
                }
            }
        }

        private void ApplyStatusToCard(GameInstallStatus status, Label statusLabel, Label pathLabel)
        {
            pathLabel.Text = status.ModDir;

            string latestAvailable = ModInstallerCore.Version;
            if (latestRelease != null && ReleaseUpdater.CompareVersions(latestRelease.VersionText, latestAvailable) > 0)
            {
                latestAvailable = latestRelease.VersionText;
            }

            string storeName = ModInstallerCore.GetStoreName(status.Target);
            if (status.WorkshopInstalled && status.ModInstalled)
            {
                string workshopVer = status.WorkshopVersion;
                if (string.IsNullOrEmpty(workshopVer))
                {
                    workshopVer = "?";
                }
                string localVer = status.InstalledVersion;
                if (string.IsNullOrEmpty(localVer))
                {
                    localVer = "?";
                }
                statusLabel.Text = "双份冲突：" + storeName + " v" + workshopVer + " + 本地 v" + localVer;
                statusLabel.ForeColor = Color.FromArgb(194, 65, 12);
                pathLabel.Text = "请点「卸载选中」清理本地副本：" + status.ModDir;
                return;
            }

            if (status.WorkshopInstalled)
            {
                string workshopVer = status.WorkshopVersion;
                if (string.IsNullOrEmpty(workshopVer))
                {
                    statusLabel.Text = "已订阅 " + storeName + "（自动更新）";
                }
                else
                {
                    statusLabel.Text = "已订阅 " + storeName + " v" + workshopVer + "（自动更新）";
                }
                statusLabel.ForeColor = Color.FromArgb(16, 124, 65);
                pathLabel.Text = storeName + "：" + status.WorkshopDllPath;
                return;
            }

            if (status.MissingInterface)
            {
                statusLabel.Text = "已检测到 DLL，缺少游戏内界面，请重新安装或更新。";
                statusLabel.ForeColor = Color.DarkOrange;
                return;
            }

            if (status.ModInstalled)
            {
                string installedVer = status.InstalledVersion;
                if (string.IsNullOrEmpty(installedVer))
                {
                    statusLabel.Text = "已安装（可覆盖更新）";
                    statusLabel.ForeColor = Color.FromArgb(16, 124, 65);
                    return;
                }

                if (ReleaseUpdater.CompareVersions(latestAvailable, installedVer) > 0)
                {
                    statusLabel.Text = "已装 v" + installedVer + " -> 可升 v" + latestAvailable;
                    statusLabel.ForeColor = Color.FromArgb(194, 65, 12);
                    return;
                }

                statusLabel.Text = "已安装 v" + installedVer + "（最新）";
                statusLabel.ForeColor = Color.FromArgb(16, 124, 65);
                return;
            }

            if (status.GameDataDetected)
            {
                statusLabel.Text = "已检测到游戏（未装 Mod）";
                statusLabel.ForeColor = Color.FromArgb(2, 132, 199);
                return;
            }

            statusLabel.Text = "未检测到游戏（仍可预装）";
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

        private void SetBusy(bool busy)
        {
            isBusy = busy;
            installButton.Enabled = !busy;
            uninstallButton.Enabled = !busy;
            checkUpdateButton.Enabled = !busy;
        }

        private async void OnInstallClick(object sender, EventArgs e)
        {
            if (isBusy)
            {
                return;
            }

            List<GameTarget> targets = GetSelectedTargets();
            if (targets.Count == 0)
            {
                MessageBox.Show(this, "请至少勾选一款游戏（CS1 或 CS2）。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            // 防止玩家在已订阅官方平台（CS1 创意工坊 / CS2 Paradox Mods）的情况下无意装出第二份本地副本。
            for (int i = 0; i < targets.Count; i++)
            {
                GameTarget target = targets[i];
                GameInstallStatus targetStatus = ModInstallerCore.Inspect(target, null);
                if (!targetStatus.WorkshopInstalled)
                {
                    continue;
                }
                string storeName = ModInstallerCore.GetStoreName(target);
                string storeId = ModInstallerCore.GetStoreItemId(target);
                string reason = "再安装本地目录副本会导致游戏同时加载两份 Mod，建议直接由官方平台自动更新。";
                if (target == GameTarget.Cs2)
                {
                    reason = "CS2 会优先加载本地目录副本并跳过 Paradox Mods 订阅更新，之后可能因旧版残留引发闪退。建议直接由 Paradox Mods 自动更新。";
                }
                DialogResult confirm = MessageBox.Show(
                    this,
                    "检测到你已经通过 " + storeName + " 订阅了天际线规划器（ID "
                        + storeId
                        + "）。\n\n" + reason + "\n确定仍要安装本地副本吗？",
                    "检测到已订阅官方 Mod",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2);
                if (confirm != DialogResult.Yes)
                {
                    return;
                }
            }

            SetBusy(true);
            AppendLog("开始安装 / 更新选中 Mod…");

            ReleaseInfo snapshot = latestRelease;
            List<InstallActionResult> results = await Task.Run(() =>
            {
                var list = new List<InstallActionResult>();
                for (int i = 0; i < targets.Count; i++)
                {
                    list.Add(ModInstallerCore.InstallOrUpdate(targets[i], null, snapshot, false));
                }
                return list;
            });

            if (IsDisposed)
            {
                return;
            }

            SetBusy(false);

            var summary = new StringBuilder();
            bool allOk = true;
            for (int i = 0; i < results.Count; i++)
            {
                InstallActionResult res = results[i];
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
                summary.AppendLine("CS1 请在「内容管理器 -> 模组」勾选启用「天际线规划器」，进图点右下角「规划图」；");
                summary.AppendLine("CS2 进城后点击左上角罗盘打开规划器，按 Esc 在选项中配置工作目录与快捷键。");
                MessageBox.Show(this, summary.ToString(), "安装完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            MessageBox.Show(this, summary.ToString(), "安装遇到问题", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        private void OnUninstallClick(object sender, EventArgs e)
        {
            if (isBusy)
            {
                return;
            }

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

        private void OnOpenModFolderClick(object sender, EventArgs e)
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

        private void OnOpenWorkspaceClick(object sender, EventArgs e)
        {
            string workspace = ModInstallerCore.ResolveWorkspaceRoot();
            Directory.CreateDirectory(workspace);
            Process.Start("explorer.exe", workspace);
        }

        private void OnOpenReleaseClick(object sender, EventArgs e)
        {
            string url = ReleaseUpdater.ReleasesPageUrl;
            if (latestRelease != null && !string.IsNullOrEmpty(latestRelease.HtmlUrl))
            {
                url = latestRelease.HtmlUrl;
            }
            Process.Start(url);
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
