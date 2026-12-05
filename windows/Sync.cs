using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Clipvault
{
    /// <summary>
    /// Two-way clipboard sync. Sending: Windows tells us the moment the clipboard changes
    /// (AddClipboardFormatListener), no polling; text, copied files (File Explorer) and images (screenshots)
    /// are sent (files and pictures uploaded to the server, up to AutoMax automatically).
    /// Passwords from password managers are relayed live (never stored). Receiving: the server's live event
    /// stream (SSE); text goes on the clipboard, photos and files up to AutoMax are downloaded from the server
    /// into Received and put on the clipboard as files
    /// (images also as a picture), exactly as if they had been copied in File Explorer.
    /// Lives on the UI thread as a hidden window, because the clipboard may only be touched from there.
    /// </summary>
    sealed class Sync : NativeWindow, IDisposable
    {
        const int WM_CLIPBOARDUPDATE = 0x031D;
        [DllImport("user32.dll", SetLastError = true)] static extern bool AddClipboardFormatListener(IntPtr hwnd);
        [DllImport("user32.dll", SetLastError = true)] static extern bool RemoveClipboardFormatListener(IntPtr hwnd);
        [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();

        /// <summary>Bigger items are never copied or downloaded automatically (they stay in Clipvault's history).</summary>
        public const long AutoMax = 25L * 1024 * 1024;
        static string ReceivedDir => Received.Dir;

        public event Action<string> StatusChanged;           // tray tooltip
        public event Action<string, string> Notify;          // title, text (balloon)
        public event Action<string> AiRequest;               // text of an AI access request

        readonly HttpClient http;      // short calls
        readonly HttpClient big;       // downloads and uploads of files
        readonly HttpClient stream;    // the long-lived event stream
        readonly System.Windows.Forms.Timer debounce = new System.Windows.Forms.Timer { Interval = 150 };
        readonly System.Windows.Forms.Timer sweep = new System.Windows.Forms.Timer { Interval = 3600 * 1000 };
        CancellationTokenSource streamCts;
        volatile bool running = true;
        string lastSent = "", lastReceived = "";              // normalized text
        string lastFiles = "", lastImage = "";                // signatures of the last files / image sent
        uint ourSeq;                                          // clipboard sequence number right after we wrote it
        DateTime ignoreUntil = DateTime.MinValue;
        string lastAppliedId = "";
        string lastSecret = "";                               // the last password relayed or received (no echo)
        public string Status { get; private set; } = "Starting…";

        public Sync()
        {
            CreateHandle(new CreateParams());
            AddClipboardFormatListener(Handle);
            debounce.Tick += (_, __) => { debounce.Stop(); OnClipboardChanged(false); };
            sweep.Tick += (_, __) => Task.Run(Sweep);
            sweep.Start();
            Task.Run(Sweep);
            var ua = $"ClipvaultDesktop/{Config.Version} (Windows)";
            http = new HttpClient { BaseAddress = new Uri(Config.Url), Timeout = TimeSpan.FromSeconds(30) };
            big = new HttpClient { BaseAddress = new Uri(Config.Url), Timeout = TimeSpan.FromMinutes(10) };
            stream = new HttpClient { BaseAddress = new Uri(Config.Url), Timeout = Timeout.InfiniteTimeSpan };
            foreach (var c in new[] { http, big, stream })
            {
                c.DefaultRequestHeaders.Add("X-Clipvault", "1");
                c.DefaultRequestHeaders.UserAgent.ParseAdd(ua);
            }
            // what is on the clipboard at start is not "new"
            lastSent = Norm(ReadClipboardText() ?? "");
            try { if (Clipboard.ContainsFileDropList()) lastFiles = FilesSignature(Clipboard.GetFileDropList().Cast<string>()); } catch { }
            Task.Run(Listen);
        }

        public static string Norm(string t) => (t ?? "").Replace("\r\n", "\n").Replace('\r', '\n').Trim();

        /// <summary>The panel copied this itself (e.g. an old clip from history): don't send it back as new.</summary>
        public void NoteCopied(string text) { lastSent = Norm(text); }

        /// <summary>"Send clipboard now" from the menu: send even if it looks unchanged.</summary>
        public void SendNow() => OnClipboardChanged(true);

        public void Reconnect() { try { streamCts?.Cancel(); } catch { } }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_CLIPBOARDUPDATE) { debounce.Stop(); debounce.Start(); }
            base.WndProc(ref m);
        }

        // ------------------------------------------------------------------ sending
        void OnClipboardChanged(bool force)
        {
            if (Config.Paused && !force) return;
            if (!force && (GetClipboardSequenceNumber() == ourSeq || DateTime.UtcNow < ignoreUntil)) return;   // our own write
            if (Ignored())
            {
                // a password manager's copy: never into the history, only live onto the other devices' clipboards
                if (!Config.SharePasswords) { if (force) Notify?.Invoke("Clipvault", "Not sent: the app that copied it marked it as private (password)."); return; }
                var secret = ReadClipboardText();
                if (string.IsNullOrEmpty(secret) || secret.Length > 8192 || (!force && Norm(secret) == lastSecret)) return;
                lastSecret = Norm(secret);
                _ = RelaySecret(secret, force);
                return;
            }
            try
            {
                // 1) files copied in File Explorer
                if (Clipboard.ContainsFileDropList())
                {
                    var paths = Clipboard.GetFileDropList().Cast<string>().ToList();
                    if (paths.Any(p => p.StartsWith(ReceivedDir, StringComparison.OrdinalIgnoreCase))) return;  // came from Clipvault
                    var files = paths.Where(File.Exists).Select(p => new FileInfo(p)).ToList();
                    if (files.Count == 0) { if (force) Notify?.Invoke("Clipvault", "Folders are not sent automatically. Upload them in Clipvault."); return; }
                    var sig = FilesSignature(paths);
                    if (!force && sig == lastFiles) return;
                    lastFiles = sig;
                    long total = files.Sum(f => f.Length);
                    if (total > AutoMax || files.Count > 50)
                    {
                        if (force) Notify?.Invoke("Clipvault", "Over 25 MB: not sent automatically. Upload it in Clipvault (up to 2 GB).");
                        return;
                    }
                    _ = SendFiles(files, force);
                    return;
                }
                // 2) text (rich text from Word or a browser also carries a picture: text wins)
                var text = ReadClipboardText();
                if (!string.IsNullOrWhiteSpace(text))
                {
                    if (text.Length > 2_000_000) return;
                    var n = Norm(text);
                    if (!force && (n == lastSent || n == lastReceived)) return;
                    lastSent = n;
                    _ = SendText(text, force);
                    return;
                }
                // 3) a picture (screenshot, "Copy image")
                if (Clipboard.ContainsImage())
                {
                    using var img = Clipboard.GetImage();
                    if (img == null) return;
                    using var ms = new MemoryStream();
                    img.Save(ms, ImageFormat.Png);
                    var bytes = ms.ToArray();
                    var sig = Convert.ToHexString(SHA256.HashData(bytes));
                    if (!force && sig == lastImage) return;
                    lastImage = sig;
                    if (bytes.Length > AutoMax) return;
                    _ = SendBytes(bytes, $"screenshot-{DateTime.Now:yyyyMMdd-HHmmss}.png", "image/png", force);
                    return;
                }
                if (force) Notify?.Invoke("Clipvault", "There is nothing to send on the clipboard.");
            }
            catch (ExternalException) { /* another app holds the clipboard; the next change will try again */ }
        }

        static string FilesSignature(IEnumerable<string> paths) =>
            string.Join("|", paths.Select(p => { try { var f = new FileInfo(p); return $"{p}:{(f.Exists ? f.Length : -1)}:{(f.Exists ? f.LastWriteTimeUtc.Ticks : 0)}"; } catch { return p; } }));

        /// <summary>Password managers mark secrets so clipboard tools leave them alone; respect that.</summary>
        static bool Ignored()
        {
            try
            {
                var d = Clipboard.GetDataObject();
                if (d == null) return false;
                var formats = d.GetFormats(false);
                return formats.Contains("ExcludeClipboardContentFromMonitorProcessing") || formats.Contains("Clipboard Viewer Ignore");
            }
            catch { return false; }
        }

        static string ReadClipboardText()
        {
            for (int i = 0; i < 5; i++)
            {
                try { return Clipboard.ContainsText() ? Clipboard.GetText() : null; }
                catch (ExternalException) { Thread.Sleep(60); }   // another app holds the clipboard for a moment
            }
            return null;
        }

        async Task SendText(string text, bool tell)
        {
            await Post(() => new StringContent(text, Encoding.UTF8, "text/plain"), null, tell, "Clipboard sent to your devices.");
        }

        Task SendBytes(byte[] bytes, string name, string mime, bool tell) =>
            Post(() => { var c = new ByteArrayContent(bytes); c.Headers.ContentType = new MediaTypeHeaderValue(mime); return c; }, name, tell, $"Sent {name}");

        async Task SendFiles(List<FileInfo> files, bool tell)
        {
            if (files.Count == 1)
            {
                var f = files[0];
                await Post(() => FileContent(f), f.Name, tell, $"Sent {f.Name}");
                return;
            }
            // several files: one group (bundle), like picking several files on the web page
            try
            {
                var title = $"{files.Count} files from {Config.Device}";
                var start = await http.PostAsync("/api/clips/bundle", new StringContent(JsonSerializer.Serialize(new { title, count = files.Count, total = files.Sum(f => f.Length), device = Config.Device }), Encoding.UTF8, "application/json"));
                start.EnsureSuccessStatusCode();
                var id = JsonDocument.Parse(await start.Content.ReadAsStringAsync()).RootElement.GetProperty("id").GetString();
                foreach (var f in files)
                {
                    using var req = new HttpRequestMessage(HttpMethod.Put, $"/api/clips/{id}/files") { Content = FileContent(f) };
                    req.Headers.Add("X-Filename", Uri.EscapeDataString(f.Name));
                    (await big.SendAsync(req)).EnsureSuccessStatusCode();
                }
                (await http.PostAsync($"/api/clips/{id}/done", new StringContent("{}", Encoding.UTF8, "application/json"))).EnsureSuccessStatusCode();
                if (tell) Notify?.Invoke("Clipvault", $"Sent {files.Count} files to your devices.");
            }
            catch (Exception e) { Log.Write("send files: " + e.Message); if (tell) Notify?.Invoke("Clipvault", "Could not send the files (is Tailscale on?)"); }
        }

        async Task RelaySecret(string text, bool tell)
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Post, "/api/clips/secret") { Content = new StringContent(JsonSerializer.Serialize(new { text, clear = 60 }), Encoding.UTF8, "application/json") };
                req.Headers.Add("X-Device", Config.Device);   // the other devices show who it came from (and it isn't sent back to us)
                var r = await http.SendAsync(req);
                r.EnsureSuccessStatusCode();
                if (tell) Notify?.Invoke("Clipvault", "Password sent to your devices' clipboards (cleared there after a minute, never stored).");
            }
            catch (Exception e) { Log.Write("relay password: " + e.Message); if (tell) Notify?.Invoke("Clipvault", "Could not send the password (is Tailscale on?)"); }
        }

        static HttpContent FileContent(FileInfo f)
        {
            var c = new StreamContent(f.OpenRead());
            c.Headers.ContentType = new MediaTypeHeaderValue(MimeOf(f.Name));
            return c;
        }

        public static string MimeOf(string name) => Path.GetExtension(name).ToLowerInvariant() switch
        {
            ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg", ".gif" => "image/gif", ".webp" => "image/webp", ".bmp" => "image/bmp",
            ".heic" => "image/heic", ".heif" => "image/heif", ".mov" => "video/quicktime", ".m4a" => "audio/mp4", ".apk" => "application/vnd.android.package-archive",
            ".doc" => "application/msword", ".xls" => "application/vnd.ms-excel", ".ppt" => "application/vnd.ms-powerpoint", ".json" => "application/json",
            ".pdf" => "application/pdf", ".txt" => "text/plain", ".csv" => "text/csv", ".zip" => "application/zip",
            ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ".pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            ".mp4" => "video/mp4", ".mp3" => "audio/mpeg", _ => "application/octet-stream",
        };

        async Task Post(Func<HttpContent> content, string filename, bool tell, string okText)
        {
            for (int attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Post, "/api/clips") { Content = content() };
                    req.Headers.Add("X-Device", Config.Device);
                    if (filename != null) req.Headers.Add("X-Filename", Uri.EscapeDataString(filename));
                    using var r = await big.SendAsync(req);
                    var body = await r.Content.ReadAsStringAsync();
                    if (!r.IsSuccessStatusCode) throw new Exception($"server said {(int)r.StatusCode}");
                    if (tell) Notify?.Invoke("Clipvault", body.Contains("\"ignored\"") ? "Not sent: that is a password from the vault." : okText);
                    return;
                }
                catch (Exception e)
                {
                    Log.Write("send failed: " + e.Message);
                    if (attempt == 2) { if (tell) Notify?.Invoke("Clipvault", "Could not send (is Tailscale on?)"); return; }
                    await Task.Delay(2000 * (attempt + 1));
                }
            }
        }

        // ------------------------------------------------------------------ receiving
        async Task Listen()
        {
            var backoff = 2000;
            while (running)
            {
                streamCts = new CancellationTokenSource();
                var ct = streamCts.Token;
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Get, "/api/events?device=" + Uri.EscapeDataString(Config.Device));
                    req.Headers.Add("Accept", "text/event-stream");
                    streamCts.CancelAfter(TimeSpan.FromSeconds(30));
                    using var r = await stream.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
                    r.EnsureSuccessStatusCode();
                    using var s = await r.Content.ReadAsStreamAsync(ct);
                    using var rd = new StreamReader(s, Encoding.UTF8);
                    SetStatus($"Live as {Config.Device}" + (Config.Paused ? " (paused)" : ""));
                    backoff = 2000;
                    _ = CatchUp();
                    string ev = "", line;
                    var data = new StringBuilder();
                    while (running)
                    {
                        streamCts.CancelAfter(TimeSpan.FromSeconds(70));   // server pings every 25 s; silence = dead link
                        line = await rd.ReadLineAsync(ct);
                        if (line == null) break;
                        if (line.Length == 0) { if (ev.Length > 0) { var e2 = ev; var d2 = data.ToString(); _ = Task.Run(() => OnEvent(e2, d2)); } ev = ""; data.Clear(); }
                        else if (line.StartsWith("event:")) ev = line.Substring(6).Trim();
                        else if (line.StartsWith("data:")) data.Append(line.Substring(5).Trim());
                    }
                }
                catch (Exception e)
                {
                    if (!running) break;
                    if (!(e is OperationCanceledException)) Log.Write("stream: " + e.Message);
                }
                if (!running) break;
                SetStatus("Offline, retrying… (is Tailscale on?)");
                await Task.Delay(backoff);
                backoff = Math.Min(backoff * 2, 15000);
            }
        }

        /// <summary>After (re)connecting: a clip sent from another device in the last 2 minutes is still applied.</summary>
        async Task CatchUp()
        {
            try
            {
                var json = await http.GetStringAsync("/api/clips/latest");
                using var doc = JsonDocument.Parse(json);
                var c = doc.RootElement;
                var created = c.TryGetProperty("created_at", out var ca) ? ca.GetInt64() : 0;
                if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - created < 120_000) await OnEvent("clip", json);
                else if (c.TryGetProperty("id", out var id)) lastAppliedId = id.GetString() ?? "";
            }
            catch { }
        }

        readonly SemaphoreSlim applyLock = new SemaphoreSlim(1, 1);   // one incoming clip at a time, in order

        async Task OnEvent(string ev, string json)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                var c = doc.RootElement;
                if (ev == "broker") { OnBroker(c); return; }
                if (ev == "secret") { OnSecret(c); return; }
                if (ev == "clip-deleted") { var did = Str(c, "id"); if (did.Length > 0) Received.DropClip(did); return; }
                if (ev != "clip") return;
                await applyLock.WaitAsync();
                try { await ApplyClip(c); } finally { applyLock.Release(); }
            }
            catch (Exception e) { Log.Write("event: " + e.Message); }
        }

        async Task ApplyClip(JsonElement c)
        {
            var id = Str(c, "id");
            if (id.Length > 0 && id == lastAppliedId) return;
            lastAppliedId = id;
            var from = Str(c, "device");
            if (from == Config.Device) return;
            var target = Str(c, "target");
            if (target.Length > 0 && target != Config.Device) return;     // sent to another device only
            if (Config.Paused) return;
            var kind = Str(c, "kind");
            long size = c.TryGetProperty("size", out var sz) && sz.ValueKind == JsonValueKind.Number ? sz.GetInt64() : 0;

            if (kind == "text")
            {
                var truncated = c.TryGetProperty("truncated", out var t) && t.ValueKind == JsonValueKind.True;
                var text = truncated ? await http.GetStringAsync($"/api/clips/{id}/raw") : Str(c, "text");
                if (string.IsNullOrEmpty(text)) return;
                OnUi(() =>
                {
                    lastReceived = Norm(text);
                    SetClipboard(() => { var d = new DataObject(); d.SetText(text, TextDataFormat.UnicodeText); return d; });
                    if (Config.NotifyIncoming) Notify?.Invoke($"From {from}", Preview(text));
                });
                SetStatus($"Live as {Config.Device} · last from {from} at {DateTime.Now:HH:mm}");
                return;
            }

            if (size > AutoMax)
            {
                var nm = Str(c, "filename");
                Notify?.Invoke($"From {from}", $"{(nm.Length > 0 ? nm : "A file")} ({size / 1048576} MB) is too big to copy automatically. Click the Clipvault icon to download it.");
                return;
            }

            // a photo, a file or a group of files: downloaded from the server into Received
            var (entryId, folder) = Received.NewEntryDir();
            List<string> rels;
            try { rels = await FetchAll(c, folder) ?? throw new IOException("download failed"); }
            catch (Exception e) { TryDeleteDir(folder); Log.Write($"receive {id}: {e.Message}"); return; }

            var expires = c.TryGetProperty("expires_at", out var ex) && ex.ValueKind == JsonValueKind.Number ? ex.GetInt64() : 0;
            var image = kind == "image" && rels.Count == 1;
            var name = rels.Count == 1 ? Path.GetFileName(rels[0]) : (Str(c, "filename").Length > 0 ? Str(c, "filename") : $"{rels.Count} files");
            Received.Add(entryId, name, from, rels, expires, id, image);
            Log.Write($"received {id} from {from}: {name}");
            var top = Received.TopItems(folder, rels);
            var moved = false;
            if (Config.AutoMove) try { top = Received.Move(entryId, image); moved = true; } catch (Exception e) { Log.Write("auto move: " + e.Message); }
            Image picture = null;
            if (image)
            {
                var file = moved && top.Count == 1 ? top[0] : Path.Combine(folder, rels[0]);
                try { using var img = Image.FromFile(file); picture = new Bitmap(img); }
                catch
                {
                    // HEIC (iPad photos) or WebP: the file stays as it is, the picture comes from the server's JPG copy
                    try
                    {
                        var bytes = await big.GetByteArrayAsync($"/api/clips/{id}/raw?as=jpeg");
                        using var ms = new MemoryStream(bytes);
                        using var img = Image.FromStream(ms);
                        picture = new Bitmap(img);
                    }
                    catch (Exception e) { Log.Write("picture: " + e.Message); }
                }
                if (moved) top = new List<string> { file };
            }
            OnUi(() =>
            {
                SetClipboard(() =>
                {
                    var d = new DataObject();
                    var list = new StringCollection(); list.AddRange(top.ToArray());
                    d.SetFileDropList(list);
                    if (picture != null) d.SetImage(picture);
                    return d;
                });
                var what = top.Count == 1 ? Path.GetFileName(top[0]) : $"{top.Count} files";
                if (Config.NotifyIncoming)
                    Notify?.Invoke($"From {from}", $"{what} is on your clipboard." + (moved ? $" Saved in {Config.MoveFolder}." : " It stays as long as the clip unless you move it (Received page)."));
            });
            SetStatus($"Live as {Config.Device} · last from {from} at {DateTime.Now:HH:mm}");
        }

        static void TryDeleteDir(string d) { try { Directory.Delete(d, true); } catch { } }

        /// <summary>Downloads every file of the clip from the server into folder; their paths relative to it, or null.</summary>
        async Task<List<string>> FetchAll(JsonElement c, string folder)
        {
            var id = Str(c, "id");
            var rels = new List<string>();
            if (Str(c, "kind") == "bundle" && c.TryGetProperty("files", out var files) && files.ValueKind == JsonValueKind.Array)
            {
                foreach (var f in files.EnumerateArray())
                {
                    var rel = Received.SafeRel(Str(f, "name"), "file");
                    var dest = Path.Combine(folder, rel);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    if (!await TryDownload($"/api/clips/{id}/files/{Str(f, "id")}/raw", dest)) return null;
                    rels.Add(rel);
                }
            }
            else
            {
                var rel = Received.SafeRel(Path.GetFileName(Str(c, "filename")), DefaultName(Str(c, "kind"), Str(c, "mime")));
                var dest = Path.Combine(folder, rel);
                if (!await TryDownload($"/api/clips/{id}/raw", dest)) return null;
                rels.Add(rel);
            }
            return rels;
        }

        async Task<bool> TryDownload(string url, string dest)
        {
            try { await Download(url, dest); return true; }
            catch (Exception e) { try { File.Delete(dest); } catch { } Log.Write($"download {url}: {e.Message}"); return false; }
        }

        /// <summary>
        /// A password copied from the vault on another device. It goes on the clipboard marked so that Windows
        /// keeps it out of clipboard history and cloud sync and clipboard managers skip it, and is cleared again
        /// after the vault's "clear copied passwords" time if it is still there.
        /// </summary>
        void OnSecret(JsonElement c)
        {
            var from = Str(c, "from");
            var text = Str(c, "text");
            if (from == Config.Device || Config.Paused || string.IsNullOrEmpty(text)) return;
            if (Norm(text) == lastSent) return;            // our own panel just copied it
            lastSecret = Norm(text);
            int clear = c.TryGetProperty("clear", out var cl) && cl.ValueKind == JsonValueKind.Number ? cl.GetInt32() : 0;
            OnUi(() =>
            {
                SetClipboard(() =>
                {
                    var d = new DataObject();
                    d.SetText(text, TextDataFormat.UnicodeText);
                    d.SetData("ExcludeClipboardContentFromMonitorProcessing", new MemoryStream(new byte[4]));
                    d.SetData("CanIncludeInClipboardHistory", new MemoryStream(BitConverter.GetBytes(0)));
                    d.SetData("CanUploadToCloudClipboard", new MemoryStream(BitConverter.GetBytes(0)));
                    return d;
                });
                var seq = ourSeq;
                if (Config.NotifyIncoming) Notify?.Invoke($"Password from {from}", clear > 0 ? $"On your clipboard. Clears in {clear} s." : "On your clipboard.");
                if (clear > 0)
                    Task.Delay(clear * 1000).ContinueWith(_ => OnUi(() =>
                    {
                        if (GetClipboardSequenceNumber() != seq) return;      // something else was copied since
                        try { ignoreUntil = DateTime.UtcNow.AddSeconds(1.5); Clipboard.Clear(); ourSeq = GetClipboardSequenceNumber(); } catch { }
                    }));
            });
            SetStatus($"Live as {Config.Device} · password from {from} at {DateTime.Now:HH:mm}");
        }

        void SetClipboard(Func<DataObject> make)
        {
            for (int i = 0; i < 5; i++)
            {
                try
                {
                    ignoreUntil = DateTime.UtcNow.AddSeconds(1.5);
                    Clipboard.SetDataObject(make(), true);
                    ourSeq = GetClipboardSequenceNumber();
                    return;
                }
                catch (ExternalException) { Thread.Sleep(80); }
            }
        }

        async Task Download(string url, string dest)
        {
            using var r = await big.GetAsync(url, HttpCompletionOption.ResponseHeadersRead);
            r.EnsureSuccessStatusCode();
            await using var src = await r.Content.ReadAsStreamAsync();
            await using var dst = File.Create(dest);
            await src.CopyToAsync(dst);
        }

        /// <summary>A file name (or folder/name from a group) that is safe on Windows and stays inside our folder.</summary>
        static string SafeRelative(string name, string fallback)
        {
            var bad = Path.GetInvalidFileNameChars();
            var parts = (name ?? "").Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries)
                .Where(p => p != "." && p != "..")
                .Select(p => new string(p.Select(ch => bad.Contains(ch) ? '_' : ch).ToArray()).Trim().TrimEnd('.'))
                .Where(p => p.Length > 0).ToArray();
            return parts.Length == 0 ? fallback : Path.Combine(parts);
        }

        static string DefaultName(string kind, string mime) => mime switch
        {
            "image/png" => "image.png", "image/jpeg" => "photo.jpg", "image/gif" => "image.gif", "image/webp" => "image.webp",
            "image/heic" => "photo.heic", "application/pdf" => "document.pdf", "text/plain" => "text.txt",
            _ => kind == "image" ? "image" : "file",
        };

        /// <summary>Received files go with their clip.</summary>
        static void Sweep()
        {
            try { Received.Sweep(); } catch (Exception e) { Log.Write("sweep: " + e.Message); }
        }

        void OnBroker(JsonElement ev)
        {
            if (Str(ev, "type") != "request") return;
            var keys = ev.TryGetProperty("keys", out var k) && k.ValueKind == JsonValueKind.Array ? k.EnumerateArray().Select(x => x.GetString()).ToArray() : new string[0];
            var who = Str(ev, "requester"); if (who.Length == 0) who = "AI";
            var reason = Str(ev, "reason");
            OnUi(() => AiRequest?.Invoke($"{who} wants {keys.Length} vault key{(keys.Length == 1 ? "" : "s")}: {string.Join(", ", keys)}" + (reason.Length > 0 ? $"\nReason: {reason}" : "")));
        }

        static string Str(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
        static string Preview(string t) { var s = Regex.Replace(t, @"\s+", " ").Trim(); return s.Length > 80 ? s.Substring(0, 80) + "…" : s; }

        void SetStatus(string s) { Status = s; OnUi(() => StatusChanged?.Invoke(s)); }

        void OnUi(Action a)
        {
            // NativeWindow has no BeginInvoke; post through the UI SynchronizationContext captured at start
            if (ui != null) ui.Post(_ => { try { a(); } catch (Exception e) { Log.Write("ui: " + e.Message); } }, null);
        }
        readonly SynchronizationContext ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

        public void Dispose()
        {
            running = false;
            try { streamCts?.Cancel(); } catch { }
            try { RemoveClipboardFormatListener(Handle); } catch { }
            debounce.Dispose();
            sweep.Dispose();
            DestroyHandle();
        }
    }
}
