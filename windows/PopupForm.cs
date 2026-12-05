using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Clipvault
{
    /// <summary>
    /// The panel that pops up above the tray icon: the Clipvault web app in WebView2 (Edge), kept alive while
    /// hidden so it opens instantly. Clicking anywhere else hides it, like the Windows Defender/volume flyouts.
    /// </summary>
    sealed class PopupForm : Form
    {
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        public event Action<string> Copied;
        /// <summary>A call from the Received page: id, method, JSON array of arguments.</summary>
        public event Action<string, string, string> Rpc;
        public DateTime HiddenAt { get; private set; } = DateTime.MinValue;
        readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(244, 245, 247) };
        bool ready, openVaultWhenReady, holdOpen;
        string deskScriptId;

        public PopupForm()
        {
            Text = "Clipvault";
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(244, 245, 247);
            KeyPreview = true;
            Controls.Add(web);
            Deactivate += (_, __) => { if (!holdOpen) HidePanel(); };
            _ = Init();
        }

        protected override CreateParams CreateParams
        {
            get { var cp = base.CreateParams; cp.ClassStyle |= 0x20000; /* CS_DROPSHADOW */ return cp; }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int round = 2; // Windows 11 rounded corners (ignored on Windows 10)
            try { DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int)); } catch { }
        }

        async System.Threading.Tasks.Task Init()
        {
            try
            {
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Config.Dir, "webview"));
                await web.EnsureCoreWebView2Async(env);
                var core = web.CoreWebView2;
                core.Settings.UserAgent += $" ClipvaultDesktop/{Config.Version}";
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.WebMessageReceived += OnMessage;
                core.PermissionRequested += (_, e) =>
                {
                    if (Ours(e.Uri) && e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead) e.State = CoreWebView2PermissionState.Allow;
                };
                core.NewWindowRequested += (_, e) => { e.Handled = true; OpenExternal(e.Uri); };
                core.NavigationStarting += (_, e) => { if (!Ours(e.Uri) && !e.Uri.StartsWith("about:")) { e.Cancel = true; OpenExternal(e.Uri); } };
                core.NavigationCompleted += (_, __) => { ready = true; if (openVaultWhenReady) OpenVault(); };
                core.ProcessFailed += (_, e) => { Log.Write("webview process failed: " + e.ProcessFailedKind); try { core.Reload(); } catch { } };
                await PushDeskState();
                core.Navigate(Config.Url + "/");
            }
            catch (WebView2RuntimeNotFoundException)
            {
                ShowMessage("Clipvault needs Microsoft Edge WebView2 (built into Windows 11).\nInstall it from microsoft.com/edge/webview2, then reopen Clipvault.");
            }
            catch (Exception e)
            {
                Log.Write("webview: " + e);
                ShowMessage("The Clipvault panel could not start:\n" + e.Message);
            }
        }

        void ShowMessage(string text)
        {
            Controls.Remove(web);
            Controls.Add(new Label { Text = text, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Padding = new Padding(24) });
        }

        static bool Ours(string uri) => uri != null && uri.StartsWith(Config.Url + "/", StringComparison.OrdinalIgnoreCase) || uri == Config.Url;

        static void OpenExternal(string uri)
        {
            if (string.IsNullOrEmpty(uri) || !(uri.StartsWith("https://") || uri.StartsWith("http://"))) return;
            try { Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); } catch { }
        }

        /// <summary>The page reports text it copied itself, so the sync doesn't send it back as new.</summary>
        void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                using var doc = JsonDocument.Parse(e.WebMessageAsJson);
                var m = doc.RootElement;
                if (m.ValueKind == JsonValueKind.Object && m.TryGetProperty("type", out var t) && t.GetString() == "noteCopied" && m.TryGetProperty("text", out var tx))
                    Copied?.Invoke(tx.GetString() ?? "");
                else if (m.ValueKind == JsonValueKind.Object && m.TryGetProperty("type", out var t2) && t2.GetString() == "hide")
                    HidePanel();
                else if (m.ValueKind == JsonValueKind.Object && m.TryGetProperty("type", out var t4) && t4.GetString() == "rpc")
                    Rpc?.Invoke(m.GetProperty("id").GetString(), m.GetProperty("method").GetString(), m.TryGetProperty("args", out var ra) ? ra.GetString() : "[]");
                else if (m.ValueKind == JsonValueKind.Object && m.TryGetProperty("type", out var t3) && t3.GetString() == "bio")
                {
                    var args = m.TryGetProperty("args", out var a) && a.ValueKind == JsonValueKind.Array ? a : default;
                    _ = OnBio(m.GetProperty("method").GetString(), args.ValueKind == JsonValueKind.Array && args.GetArrayLength() > 0 ? args[0].GetString() : null,
                        m.TryGetProperty("id", out var id) ? id.GetString() : "");
                }
            }
            catch { }
        }

        // ------------------------------------------------------------------ Windows Hello vault unlock
        /// <summary>The page reads window.__cvDesk = { bio: 'ready'|'none', bioOn, received, device } (set before the page loads and after changes).</summary>
        async System.Threading.Tasks.Task PushDeskState()
        {
            var core = web.CoreWebView2;
            if (core == null) return;
            var js = $"window.__cvDesk = {{ bio: '{(await Hello.Available() ? "ready" : "none")}', bioOn: {(Hello.Enabled ? "true" : "false")}, received: true, device: {JsonSerializer.Serialize(Config.Device)} }};";
            if (deskScriptId != null) core.RemoveScriptToExecuteOnDocumentCreated(deskScriptId);
            deskScriptId = await core.AddScriptToExecuteOnDocumentCreatedAsync(js);
            if (ready) await core.ExecuteScriptAsync(js);
        }

        async System.Threading.Tasks.Task OnBio(string method, string arg, string id)
        {
            bool ok = true; string data = null;
            try
            {
                switch (method)
                {
                    case "bioDisable": Hello.Disable(); break;
                    case "bioEnroll": await WithHello(() => Hello.Enroll(Convert.FromBase64String(arg))); break;
                    case "bioUnlock":
                        byte[] raw = null;
                        await WithHello(async () => raw = await Hello.Unlock());
                        data = Convert.ToBase64String(raw);
                        break;
                    default: ok = false; data = "unknown"; break;
                }
            }
            catch (Exception e) { ok = false; data = e.Message; if (data != "cancelled") Log.Write("hello: " + e.Message); }
            await PushDeskState();
            if (!string.IsNullOrEmpty(id))
                await web.CoreWebView2.ExecuteScriptAsync($"window.__cvBio({JsonSerializer.Serialize(id)}, {(ok ? "true" : "false")}, {JsonSerializer.Serialize(data)})");
        }

        public void RpcReply(string id, bool ok, string json)
        {
            if (!ready || web.CoreWebView2 == null) return;
            _ = web.CoreWebView2.ExecuteScriptAsync($"window.__cvRpc && window.__cvRpc({JsonSerializer.Serialize(id)}, {(ok ? "true" : "false")}, {JsonSerializer.Serialize(json)})");
        }

        /// <summary>The Received page's state (received files, folder settings) whenever it changes.</summary>
        public void PushReceived(string json)
        {
            if (!ready || web.CoreWebView2 == null) return;
            _ = web.CoreWebView2.ExecuteScriptAsync("window.__cvNative && window.__cvNative('received', " + json + ")");
        }

        /// <summary>A file/folder dialog takes the focus: keep the panel open meanwhile.</summary>
        public T Hold<T>(Func<T> dialog)
        {
            holdOpen = true; TopMost = false;
            try { return dialog(); }
            finally { holdOpen = false; TopMost = true; if (Visible) { Activate(); web.Focus(); } }
        }

        /// <summary>The Hello dialog takes the focus: keep the panel open (and below it) meanwhile, then bring it back.</summary>
        async System.Threading.Tasks.Task WithHello(Func<System.Threading.Tasks.Task> op)
        {
            holdOpen = true; TopMost = false;
            try { await op(); }
            finally { holdOpen = false; TopMost = true; if (Visible) { Activate(); web.Focus(); } }
        }

        public void ShowPanel(bool vault, bool received = false)
        {
            float scale = DeviceDpi / 96f;
            var size = new Size((int)(430 * scale), (int)(680 * scale));
            var screen = Screen.FromPoint(Cursor.Position);
            var wa = screen.WorkingArea;
            int margin = (int)(12 * scale);
            size.Height = Math.Min(size.Height, wa.Height - 2 * margin);
            // next to the taskbar, wherever it is
            int x = wa.Right - size.Width - margin, y = wa.Bottom - size.Height - margin;
            if (wa.Top > screen.Bounds.Top) y = wa.Top + margin;          // taskbar at the top
            if (wa.Left > screen.Bounds.Left) x = wa.Left + margin;       // taskbar on the left
            Bounds = new Rectangle(new Point(x, y), size);
            Show();
            Activate();
            web.Focus();
            // make sure the list is live and current (it may have been hidden through a server update)
            if (ready) _ = web.CoreWebView2.ExecuteScriptAsync("window.__cvPanelShown && window.__cvPanelShown()");
            if (vault) { if (ready) OpenVault(); else openVaultWhenReady = true; }
            if (received && ready) _ = web.CoreWebView2.ExecuteScriptAsync("document.querySelector('#tab-received') && document.querySelector('#tab-received').click()");
        }

        void OpenVault()
        {
            openVaultWhenReady = false;
            _ = web.CoreWebView2?.ExecuteScriptAsync("document.querySelector('#tab-vault') && document.querySelector('#tab-vault').click()");
        }

        public void HidePanel()
        {
            if (!Visible) return;
            HiddenAt = DateTime.UtcNow;
            Hide();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; HidePanel(); return; }
            base.OnFormClosing(e);
        }
    }
}
