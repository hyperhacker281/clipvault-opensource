using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Clipvault
{
    /// <summary>The tray icon, its menu, the pop-up panel and the background sync.</summary>
    sealed class TrayApp : ApplicationContext
    {
        readonly NotifyIcon tray;
        readonly Control ui = new Control();      // for marshalling onto the UI thread
        readonly Sync sync;
        readonly ToolStripMenuItem statusItem, pauseItem, notifyItem, startItem;
        PopupForm popup;
        Action balloonClick;
        readonly System.Windows.Forms.Timer updateTimer = new System.Windows.Forms.Timer { Interval = 6 * 3600 * 1000 };

        public TrayApp(EventWaitHandle show, EventWaitHandle quit, bool background)
        {
            ui.CreateControl();
            var icon = LoadIcon();
            var menu = new ContextMenuStrip();
            var open = new ToolStripMenuItem("Open Clipvault", null, (_, __) => ShowPopup()) { Font = new Font(SystemFonts.MenuFont, FontStyle.Bold) };
            statusItem = new ToolStripMenuItem("Starting…") { Enabled = false };
            pauseItem = new ToolStripMenuItem("Pause sync", null, (_, __) => { Config.Paused = !Config.Paused; pauseItem.Checked = Config.Paused; UpdateTooltip(sync.Status); }) { Checked = Config.Paused };
            notifyItem = new ToolStripMenuItem("Show a note when a clip arrives", null, (_, __) => { Config.NotifyIncoming = !Config.NotifyIncoming; notifyItem.Checked = Config.NotifyIncoming; }) { Checked = Config.NotifyIncoming };
            startItem = new ToolStripMenuItem("Start with Windows", null, (_, __) => { Installer.StartsWithWindows = !Installer.StartsWithWindows; startItem.Checked = Installer.StartsWithWindows; }) { Checked = Installer.StartsWithWindows };
            menu.Items.AddRange(new ToolStripItem[] {
                open,
                new ToolStripMenuItem("Send clipboard now", null, (_, __) => sync.SendNow()),
                new ToolStripSeparator(),
                pauseItem, notifyItem, startItem,
                new ToolStripMenuItem("Device name…", null, (_, __) => RenameDevice()),
                new ToolStripMenuItem("Open in browser", null, (_, __) => OpenBrowser(Config.Url)),
                new ToolStripSeparator(),
                statusItem,
                new ToolStripMenuItem($"Version {Config.Version}") { Enabled = false },
                new ToolStripMenuItem("Remove Clipvault from this PC…", null, (_, __) => { if (Installer.Uninstall(true)) Quit(); }),
                new ToolStripMenuItem("Quit", null, (_, __) => Quit()),
            });

            tray = new NotifyIcon { Icon = icon, Text = "Clipvault", ContextMenuStrip = menu, Visible = true };
            tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) TogglePopup(); };
            tray.BalloonTipClicked += (_, __) => { var a = balloonClick; balloonClick = null; if (a != null) a(); else ShowPopup(); };

            sync = new Sync();
            sync.StatusChanged += UpdateTooltip;
            sync.Notify += (title, text) => OnUi(() => Balloon(title, text, null));
            sync.AiRequest += text => OnUi(() => Balloon("AI access request", text + "\nClick to approve or deny.", () => ShowPopup(vault: true)));

            // the Received page follows the received files
            Received.Changed += json => OnUi(() => { if (popup != null && !popup.IsDisposed) popup.PushReceived(json); });

            // a second launch asks us to show the panel; the installer asks us to quit (update / removal)
            ThreadPool.RegisterWaitForSingleObject(show, (_, __) => OnUi(() => ShowPopup()), null, -1, false);
            ThreadPool.RegisterWaitForSingleObject(quit, (_, __) => OnUi(Quit), null, -1, true);
            SystemEvents.PowerModeChanged += (_, e) => { if (e.Mode == PowerModes.Resume) sync.Reconnect(); };

            updateTimer.Tick += (_, __) => _ = CheckForUpdate();
            updateTimer.Start();
            _ = Task.Delay(60_000).ContinueWith(_ => CheckForUpdate());

            if (!background) OnUi(() => ShowPopup());
            Log.Write($"started {Config.Version} as {Config.Device}");
        }

        static Icon LoadIcon()
        {
            using var s = typeof(TrayApp).Assembly.GetManifestResourceStream("clipvault.ico");
            return s != null ? new Icon(s, SystemInformation.SmallIconSize) : SystemIcons.Application;
        }

        void OnUi(Action a) { if (ui.IsHandleCreated) ui.BeginInvoke(a); }

        void UpdateTooltip(string status)
        {
            OnUi(() =>
            {
                var s = Config.Paused ? "Paused · " + status : status;
                statusItem.Text = s;
                var tip = "Clipvault · " + s;
                tray.Text = tip.Length > 127 ? tip.Substring(0, 127) : tip;
            });
        }

        void Balloon(string title, string text, Action onClick)
        {
            balloonClick = onClick;
            tray.ShowBalloonTip(5000, title, text, ToolTipIcon.None);
        }

        // ------------------------------------------------------------------ panel
        PopupForm Popup()
        {
            if (popup == null || popup.IsDisposed)
            {
                popup = new PopupForm();
                popup.Copied += text => sync.NoteCopied(text);
                popup.Rpc += (id, method, args) => OnRpc(id, method, args);
            }
            return popup;
        }
        void TogglePopup()
        {
            var p = Popup();
            if (p.Visible) p.HidePanel();
            else if ((DateTime.UtcNow - p.HiddenAt).TotalMilliseconds > 300) p.ShowPanel(false);  // the click that just closed it
        }
        void ShowPopup(bool vault = false, bool received = false) => Popup().ShowPanel(vault, received);

        // ------------------------------------------------------------------ Received page calls
        void OnRpc(string id, string method, string argsJson)
        {
            string[] a;
            try { a = JsonSerializer.Deserialize<JsonElement[]>(argsJson ?? "[]").Select(x => x.ValueKind == JsonValueKind.String ? x.GetString() : x.ToString()).ToArray(); }
            catch { a = new string[0]; }
            string Arg(int i) => i < a.Length ? a[i] : "";
            void Reply(bool ok, object data) => popup?.RpcReply(id, ok, data is string str ? JsonSerializer.Serialize(str) : data is System.Text.Json.Nodes.JsonNode n ? n.ToJsonString() : JsonSerializer.Serialize(data));
            try
            {
                switch (method)
                {
                    case "state": Reply(true, Received.State()); break;
                    case "open":
                    {
                        var paths = Received.Paths(Arg(0));
                        if (paths.Count == 0) { Reply(false, "That file is gone"); break; }
                        var target = paths.Count == 1 ? paths[0] : Path.Combine(Received.Dir, Arg(0));
                        Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
                        Reply(true, true);
                        break;
                    }
                    case "reveal":
                    {
                        var paths = Received.Paths(Arg(0));
                        if (paths.Count == 0) { Reply(false, "That file is gone"); break; }
                        Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{paths[0]}\"") { UseShellExecute = false });
                        Reply(true, true);
                        break;
                    }
                    case "move":
                    {
                        var moved = Received.Move(Arg(0));
                        Reply(true, Config.MoveFolder);
                        if (moved.Count > 0) Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{moved[0]}\"") { UseShellExecute = false });
                        break;
                    }
                    case "delete": Received.Remove(Arg(0)); Reply(true, true); break;
                    case "pickFolder":
                    {
                        using var dlg = new FolderBrowserDialog { Description = "Where should \"Move\" put received files?", UseDescriptionForTitle = true, SelectedPath = Config.MoveFolder };
                        if (popup.Hold(() => dlg.ShowDialog(popup)) == DialogResult.OK) { Config.MoveFolder = dlg.SelectedPath; Received.Change(); }
                        Reply(true, true);
                        break;
                    }
                    case "set":
                        if (Arg(0) == "autoMove") Config.AutoMove = Arg(1) == "true";
                        Received.Change();
                        Reply(true, true);
                        break;
                    default: Reply(false, "Unknown call " + method); break;
                }
            }
            catch (Exception e) { Log.Write($"rpc {method}: {e.Message}"); Reply(false, e.Message); }
        }

        // ------------------------------------------------------------------ menu actions
        void RenameDevice()
        {
            var name = Prompt("Device name", "Shown on clips this laptop sends:", Config.Device);
            if (string.IsNullOrWhiteSpace(name)) return;
            Config.Device = name;
            sync.Reconnect();
        }

        static string Prompt(string title, string label, string value)
        {
            using var f = new Form { Text = title, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
                StartPosition = FormStartPosition.CenterScreen, AutoScaleMode = AutoScaleMode.Dpi, ClientSize = new Size(360, 120), TopMost = true };
            var l = new Label { Text = label, Left = 12, Top = 12, Width = 336 };
            var t = new TextBox { Text = value, Left = 12, Top = 38, Width = 336 };
            var ok = new Button { Text = "Save", DialogResult = DialogResult.OK, Left = 188, Top = 78, Width = 76 };
            var cancel = new Button { Text = "Cancel", DialogResult = DialogResult.Cancel, Left = 272, Top = 78, Width = 76 };
            f.Controls.AddRange(new Control[] { l, t, ok, cancel });
            f.AcceptButton = ok; f.CancelButton = cancel;
            return f.ShowDialog() == DialogResult.OK ? t.Text : null;
        }

        static void OpenBrowser(string url)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
        }

        /// <summary>
        /// Updates come the same way as the Android app: a pinned clip "Clipvault-Windows-x.y.z.exe" uploaded by
        /// "Clipvault release". A newer one is downloaded and installed quietly, then this copy quits.
        /// </summary>
        async Task CheckForUpdate()
        {
            try
            {
                using var http = new HttpClient { BaseAddress = new Uri(Config.Url), Timeout = TimeSpan.FromMinutes(10) };
                http.DefaultRequestHeaders.Add("X-Clipvault", "1");
                using var doc = JsonDocument.Parse(await http.GetStringAsync("/api/clips"));
                var mine = Version.Parse(Config.Version);
                string bestId = null; Version best = mine;
                foreach (var c in doc.RootElement.GetProperty("clips").EnumerateArray())
                {
                    var name = c.TryGetProperty("filename", out var fn) && fn.ValueKind == JsonValueKind.String ? fn.GetString() : "";
                    var m = Regex.Match(name ?? "", @"^Clipvault-Windows-(\d+\.\d+\.\d+)\.exe$");
                    var pinned = c.TryGetProperty("pinned", out var pn) && pn.ValueKind == JsonValueKind.True;
                    var dev = c.TryGetProperty("device", out var dv) ? dv.GetString() : "";
                    if (!m.Success || !pinned || dev != "Clipvault release") continue;
                    var v = Version.Parse(m.Groups[1].Value);
                    if (v > best) { best = v; bestId = c.GetProperty("id").GetString(); }
                }
                if (bestId == null) return;
                Log.Write($"updating {mine} -> {best}");
                var file = Path.Combine(Config.AppDir, "update.exe");
                using (var r = await http.GetStreamAsync($"/api/clips/{bestId}/raw"))
                using (var f = File.Create(file)) await r.CopyToAsync(f);
                Process.Start(new ProcessStartInfo(file, "--update") { UseShellExecute = false });
            }
            catch (Exception e) { Log.Write("update check: " + e.Message); }
        }

        void Quit()
        {
            try { tray.Visible = false; } catch { }
            try { sync.Dispose(); } catch { }
            try { popup?.Dispose(); } catch { }
            ExitThread();
        }
    }
}
