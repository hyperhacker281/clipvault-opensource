using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Clipvault
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.ThreadException += (_, e) => Log.Write("ui error: " + e.Exception);
            AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Write("fatal: " + e.ExceptionObject);

            if (args.Contains("--uninstall")) { Installer.Uninstall(true); return; }

            // Downloaded copy (or an update): install into %LOCALAPPDATA%\Clipvault\app and start from there.
            if (!Installer.RunningInstalled()) { Installer.InstallFrom(Environment.ProcessPath, args.Contains("--update")); return; }

            using var mutex = new Mutex(true, @"Local\ClipvaultDesktop", out bool first);
            using var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\ClipvaultDesktopShow");
            using var quit = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\ClipvaultDesktopQuit");
            if (!first) { show.Set(); return; }   // already running: open its panel instead
            Application.Run(new TrayApp(show, quit, args.Contains("--background")));
        }
    }

    /// <summary>
    /// Paths, server address and the few settings. Everything (exe, settings, log, panel cache) lives in the
    /// install folder the owner picked (HKCU\Software\Clipvault\InstallDir); without a choice it is the old
    /// default %LOCALAPPDATA%\Clipvault, with the exe in its "app" subfolder.
    /// </summary>
    static class Config
    {
        public static readonly string Url = (Environment.GetEnvironmentVariable("CLIPVAULT_URL") ?? "http://127.0.0.1:8080").TrimEnd('/');
        const string Key = @"Software\Clipvault";
        public static readonly string LegacyDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Clipvault");
        public static string Dir { get; private set; } = ChosenDir() ?? LegacyDir;
        public static string AppDir => SameDir(Dir, LegacyDir) ? Path.Combine(LegacyDir, "app") : Dir;
        public static string InstalledExe => Path.Combine(AppDir, "Clipvault.exe");
        static string SettingsFile => Path.Combine(Dir, "app-settings.json");
        static string DeviceFile => Path.Combine(Dir, "device.txt");

        static string ChosenDir()
        {
            try { using var k = Registry.CurrentUser.OpenSubKey(Key); var d = k?.GetValue("InstallDir") as string; return string.IsNullOrWhiteSpace(d) ? null : d; }
            catch { return null; }
        }
        public static void SetInstallDir(string dir)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(Key)) k.SetValue("InstallDir", dir);
            Dir = dir; flags = null;
        }
        public static void ForgetInstallDir() { try { Registry.CurrentUser.DeleteSubKeyTree(Key, false); } catch { } }
        public static bool SameDir(string a, string b) =>
            string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

        public static string Version
        {
            get { var v = typeof(Config).Assembly.GetName().Version; return v == null ? "0.0.0" : $"{v.Major}.{v.Minor}.{v.Build}"; }
        }

        public static string Device
        {
            get
            {
                try { var d = Clean(File.ReadAllText(DeviceFile)); if (d.Length > 0) return d; } catch { }
                return Clean(Environment.MachineName);
            }
            set { Directory.CreateDirectory(Dir); File.WriteAllText(DeviceFile, Clean(value)); }
        }

        /// <summary>The server keeps letters, digits, spaces and . _ ' ( ) - in device names; headers must stay ASCII.</summary>
        public static string Clean(string s)
        {
            var chars = (s ?? "").Trim().Where(c => c < 128 && (char.IsLetterOrDigit(c) || " ._'()-".IndexOf(c) >= 0)).ToArray();
            var r = new string(chars);
            return r.Length > 40 ? r.Substring(0, 40) : r;
        }

        static Dictionary<string, bool> flags;
        static Dictionary<string, bool> Flags
        {
            get
            {
                if (flags != null) return flags;
                try { flags = JsonSerializer.Deserialize<Dictionary<string, bool>>(File.ReadAllText(SettingsFile)); } catch { }
                return flags ??= new Dictionary<string, bool>();
            }
        }
        public static bool Get(string key, bool def) => Flags.TryGetValue(key, out var v) ? v : def;
        public static void Set(string key, bool value)
        {
            Flags[key] = value;
            try { Directory.CreateDirectory(Dir); File.WriteAllText(SettingsFile, JsonSerializer.Serialize(Flags)); } catch { }
        }

        public static bool Paused { get => Get("paused", false); set => Set("paused", value); }
        public static bool NotifyIncoming { get => Get("notifyIncoming", false); set => Set("notifyIncoming", value); }
        /// <summary>Passwords copied in a password manager go live to the other devices' clipboards (never stored).</summary>
        public static bool SharePasswords { get => Get("sharePasswords", true); set => Set("sharePasswords", value); }
        public static bool AutoMove { get => Get("autoMove", false); set => Set("autoMove", value); }

        // text settings (received files)
        static string StringsFile => Path.Combine(Dir, "app-strings.json");
        static Dictionary<string, string> strings;
        static readonly object stringsGate = new object();
        static Dictionary<string, string> Strings
        {
            get
            {
                if (strings != null) return strings;
                try { strings = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(StringsFile)); } catch { }
                return strings ??= new Dictionary<string, string>();
            }
        }
        public static string GetString(string key, string def) { lock (stringsGate) return Strings.TryGetValue(key, out var v) ? v : def; }
        public static void SetString(string key, string value)
        {
            lock (stringsGate)
            {
                if (value == null) Strings.Remove(key); else Strings[key] = value;
                try { Directory.CreateDirectory(Dir); File.WriteAllText(StringsFile, JsonSerializer.Serialize(Strings)); } catch { }
            }
        }
        public static string MoveFolder
        {
            get { var f = GetString("moveFolder", ""); return f.Length > 0 ? f : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "Clipvault"); }
            set => SetString("moveFolder", value);
        }
    }

    static class Log
    {
        static readonly object gate = new object();
        public static void Write(string msg)
        {
            lock (gate)
            {
                try
                {
                    var file = Path.Combine(Config.Dir, "app.log");
                    Directory.CreateDirectory(Config.Dir);
                    if (File.Exists(file) && new FileInfo(file).Length > 256 * 1024) File.Delete(file);
                    File.AppendAllText(file, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}  {msg}{Environment.NewLine}");
                }
                catch { }
            }
        }
    }

    /// <summary>Self-install: copy into %LOCALAPPDATA%, start with Windows, replace the old PowerShell helper.</summary>
    static class Installer
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        static readonly string StartMenuLink = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Clipvault.lnk");

        public static bool RunningInstalled() =>
            string.Equals(Path.GetFullPath(Environment.ProcessPath), Path.GetFullPath(Config.InstalledExe), StringComparison.OrdinalIgnoreCase);

        public static bool StartsWithWindows
        {
            get { using var k = Registry.CurrentUser.OpenSubKey(RunKey); return k?.GetValue("Clipvault") != null; }
            set
            {
                using var k = Registry.CurrentUser.CreateSubKey(RunKey);
                if (value) k.SetValue("Clipvault", $"\"{Config.InstalledExe}\" --background");
                else k.DeleteValue("Clipvault", false);
            }
        }

        public static void InstallFrom(string source, bool quiet)
        {
            try
            {
                if (!quiet && !ChooseFolder()) return;
                StopRunning();
                Directory.CreateDirectory(Config.AppDir);
                for (int i = 0; ; i++)
                {
                    try { File.Copy(source, Config.InstalledExe, true); break; }
                    catch (IOException) when (i < 20) { Thread.Sleep(500); }
                }
                RemoveOldHelper();
                MoveOffLegacy();
                StartsWithWindows = true;
                MakeStartMenuLink();
                Process.Start(new ProcessStartInfo(Config.InstalledExe) { UseShellExecute = false, Arguments = quiet ? "--background" : "" });
                Log.Write($"installed {Config.Version} from {source}");
                if (!quiet)
                    MessageBox.Show("Clipvault is installed and running.\n\nIts icon is at the bottom right of the taskbar (if you don't see it, click the ^ arrow and drag the icon onto the taskbar). Click it to open Clipvault.\n\nIt starts with Windows and keeps your clipboard in sync in the background.",
                        "Clipvault", MessageBoxButtons.OK, MessageBoxIcon.Information);
                else if (!string.Equals(source, Config.InstalledExe, StringComparison.OrdinalIgnoreCase))
                    TryDeleteLater(source);
            }
            catch (Exception e)
            {
                Log.Write("install failed: " + e);
                MessageBox.Show("Clipvault could not be installed:\n" + e.Message, "Clipvault", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        public static bool Uninstall(bool ask)
        {
            if (ask && MessageBox.Show("Remove Clipvault from this PC? Your clips and vault stay on the server.", "Clipvault",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return false;
            StartsWithWindows = false;
            try { File.Delete(StartMenuLink); } catch { }
            Config.ForgetInstallDir();
            if (RunningInstalled()) { RemoveFolderLater(); return true; }   // called from the running app: it exits next
            StopRunning();
            RemoveFolderLater();
            MessageBox.Show("Clipvault has been removed from this PC.", "Clipvault");
            return true;
        }

        /// <summary>First install by hand: ask where to put Clipvault (a "Clipvault" folder is made inside).</summary>
        static bool ChooseFolder()
        {
            using var dlg = new FolderBrowserDialog
            {
                Description = "Choose where to install Clipvault. A \"Clipvault\" folder is created inside the folder you pick; the app keeps all its files there.",
                UseDescriptionForTitle = true,
                SelectedPath = SameDir(Config.Dir, Config.LegacyDir) ? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) : Path.GetDirectoryName(Config.Dir.TrimEnd('\\')),
            };
            if (dlg.ShowDialog() != DialogResult.OK) return false;
            var dir = dlg.SelectedPath;
            if (!string.Equals(Path.GetFileName(dir.TrimEnd('\\')), "Clipvault", StringComparison.OrdinalIgnoreCase)) dir = Path.Combine(dir, "Clipvault");
            if (!SameDir(dir, Config.LegacyDir)) Config.SetInstallDir(dir);
            return true;
        }
        static bool SameDir(string a, string b) => Config.SameDir(a, b);

        /// <summary>Installed somewhere else than the old default: bring the device name/settings along, then delete the old folder.</summary>
        static void MoveOffLegacy()
        {
            if (SameDir(Config.Dir, Config.LegacyDir) || !Directory.Exists(Config.LegacyDir)) return;
            foreach (var f in new[] { "device.txt", "app-settings.json" })
            {
                var from = Path.Combine(Config.LegacyDir, f); var to = Path.Combine(Config.Dir, f);
                try { if (File.Exists(from) && !File.Exists(to)) File.Copy(from, to); } catch { }
            }
            try { Directory.Delete(Config.LegacyDir, true); }
            catch { Process.Start(new ProcessStartInfo("cmd.exe", $"/c timeout /t 5 /nobreak >nul & rmdir /s /q \"{Config.LegacyDir}\"") { CreateNoWindow = true, UseShellExecute = false }); }
        }

        /// <summary>Ask a running copy to quit, then make sure it is gone (so its file can be replaced), wherever it was installed.</summary>
        static void StopRunning()
        {
            try { if (EventWaitHandle.TryOpenExisting(@"Local\ClipvaultDesktopQuit", out var q)) { q.Set(); q.Dispose(); } } catch { }
            var me = Environment.ProcessId;
            for (int i = 0; i < 30; i++)
            {
                var others = Process.GetProcessesByName("Clipvault").Where(p => p.Id != me).ToList();
                if (others.Count == 0) return;
                if (i == 20) foreach (var p in others) try { p.Kill(); } catch { }
                Thread.Sleep(200);
            }
        }

        /// <summary>The earlier PowerShell helper (clipvault-setup.cmd) would sync twice alongside the app.</summary>
        static void RemoveOldHelper()
        {
            var pidFile = Path.Combine(Config.LegacyDir, "sync.pid");
            try { if (File.Exists(pidFile) && int.TryParse(File.ReadAllText(pidFile).Trim(), out var pid)) Process.GetProcessById(pid).Kill(); } catch { }
            var startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
            foreach (var f in new[] { Path.Combine(startup, "Clipvault sync.cmd"), Path.Combine(startup, "Clipvault sync.lnk"),
                                      pidFile, Path.Combine(Config.LegacyDir, "clipvault-sync.ps1"), Path.Combine(Config.LegacyDir, "sync.log") })
                try { File.Delete(f); } catch { }
        }

        static void MakeStartMenuLink()
        {
            // via PowerShell: WScript.Shell is the simplest way to write a .lnk without extra libraries
            var ps = "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CV_LNK);$s.TargetPath=$env:CV_EXE;$s.Description='Clipvault';$s.Save()";
            try
            {
                var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -WindowStyle Hidden -Command \"" + ps + "\"")
                { CreateNoWindow = true, UseShellExecute = false };
                psi.Environment["CV_LNK"] = StartMenuLink;
                psi.Environment["CV_EXE"] = Config.InstalledExe;
                Process.Start(psi)?.WaitForExit(10000);
            }
            catch (Exception e) { Log.Write("start menu link: " + e.Message); }
        }

        static void RemoveFolderLater()
        {
            var target = SameDir(Config.Dir, Config.LegacyDir) ? Config.LegacyDir : Config.Dir;   // everything of ours
            var cmd = $"/c timeout /t 3 /nobreak >nul & rmdir /s /q \"{target}\"";
            Process.Start(new ProcessStartInfo("cmd.exe", cmd) { CreateNoWindow = true, UseShellExecute = false });
        }

        static void TryDeleteLater(string file)
        {
            Process.Start(new ProcessStartInfo("cmd.exe", $"/c timeout /t 3 /nobreak >nul & del /f /q \"{file}\"") { CreateNoWindow = true, UseShellExecute = false });
        }
    }
}
