using System;
using System.Collections.Generic;
using System.Windows.Forms;

namespace SkylinesMapPlanner.Installer
{
    /// <summary>
    /// 天际线规划器 Mod 安装器入口：无参数双击启动图形界面；传入 --cs1 / --cs2 / --all / --uninstall 时支持静默执行。
    /// </summary>
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            if (args != null && args.Length > 0)
            {
                return RunCli(args);
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new InstallerForm());
            return 0;
        }

        private static int RunCli(string[] args)
        {
            bool wantCs1 = false;
            bool wantCs2 = false;
            bool uninstall = false;
            string cs1DataDir = null;
            string cs2DataDir = null;

            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (string.Equals(arg, "--cs1", StringComparison.OrdinalIgnoreCase))
                {
                    wantCs1 = true;
                }
                else if (string.Equals(arg, "--cs2", StringComparison.OrdinalIgnoreCase))
                {
                    wantCs2 = true;
                }
                else if (string.Equals(arg, "--all", StringComparison.OrdinalIgnoreCase))
                {
                    wantCs1 = true;
                    wantCs2 = true;
                }
                else if (string.Equals(arg, "--uninstall", StringComparison.OrdinalIgnoreCase))
                {
                    uninstall = true;
                }
                else if (string.Equals(arg, "--cs1-data-dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    i++;
                    cs1DataDir = args[i];
                }
                else if (string.Equals(arg, "--cs2-data-dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    i++;
                    cs2DataDir = args[i];
                }
            }

            var targets = new List<GameTarget>();
            if (wantCs1 || wantCs2)
            {
                if (wantCs1)
                {
                    targets.Add(GameTarget.Cs1);
                }
                if (wantCs2)
                {
                    targets.Add(GameTarget.Cs2);
                }
            }
            else
            {
                // 未显式指定游戏代际时自动检测已安装的游戏；均未检测到则默认全装。
                GameInstallStatus cs1 = ModInstallerCore.Inspect(GameTarget.Cs1, cs1DataDir);
                GameInstallStatus cs2 = ModInstallerCore.Inspect(GameTarget.Cs2, cs2DataDir);
                if (cs1.GameDataDetected)
                {
                    targets.Add(GameTarget.Cs1);
                }
                if (cs2.GameDataDetected)
                {
                    targets.Add(GameTarget.Cs2);
                }
                if (targets.Count == 0)
                {
                    targets.Add(GameTarget.Cs1);
                    targets.Add(GameTarget.Cs2);
                }
            }

            bool allOk = true;
            for (int i = 0; i < targets.Count; i++)
            {
                GameTarget target = targets[i];
                string customDir = cs2DataDir;
                if (target == GameTarget.Cs1)
                {
                    customDir = cs1DataDir;
                }

                InstallActionResult res;
                if (uninstall)
                {
                    res = ModInstallerCore.Uninstall(target, customDir);
                }
                else
                {
                    res = ModInstallerCore.Install(target, customDir);
                }

                if (!res.Success)
                {
                    allOk = false;
                }
            }

            if (allOk)
            {
                return 0;
            }
            return 1;
        }
    }
}
