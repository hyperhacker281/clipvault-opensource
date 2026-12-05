using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Clipvault
{
    /// <summary>
    /// Photos and files this PC received from Clipvault clips, in &lt;InstallDir&gt;\received\&lt;entry&gt;\.
    /// Each lives as long as its clip (1 day unless pinned) unless the owner moves it to their folder
    /// (Received page; default Downloads\Clipvault), which keeps it for good.
    /// </summary>
    static class Received
    {
        public static string Dir => Path.Combine(Config.Dir, "received");
        static string IndexFile => Path.Combine(Dir, "index.json");
        static readonly object gate = new();

        static JsonArray Load() { try { return JsonNode.Parse(File.ReadAllText(IndexFile)) as JsonArray ?? new JsonArray(); } catch { return new JsonArray(); } }
        static void Save(JsonArray a) { Directory.CreateDirectory(Dir); File.WriteAllText(IndexFile, a.ToJsonString()); }
        static IEnumerable<JsonObject> Each(JsonArray a) => a.OfType<JsonObject>();
        static string S(JsonNode n, string k) => n?[k]?.GetValueKind() == JsonValueKind.String ? (string)n[k] : "";
        static long L(JsonNode n, string k) => n?[k]?.GetValueKind() == JsonValueKind.Number ? (long)n[k] : 0;

        /// <summary>The Received page's state (JSON) whenever something changes.</summary>
        public static event Action<string> Changed;
        static System.Threading.Timer pushTimer;
        public static void Change()
        {
            pushTimer ??= new System.Threading.Timer(_ => { try { Changed?.Invoke(State().ToJsonString()); } catch (Exception e) { Log.Write("received state: " + e.Message); } });
            pushTimer.Change(250, System.Threading.Timeout.Infinite);
        }

        public static JsonObject State() => new JsonObject
        {
            ["platform"] = "windows",
            ["received"] = List(),
            ["settings"] = new JsonObject { ["folder"] = Config.MoveFolder, ["autoMove"] = Config.AutoMove },
        };

        public static (string id, string folder) NewEntryDir()
        {
            var id = Guid.NewGuid().ToString("N").Substring(0, 16);
            var folder = Path.Combine(Dir, id);
            Directory.CreateDirectory(folder);
            return (id, folder);
        }

        public sealed class Entry { public string Id, Name, From, Folder; public List<string> Files; }

        public static Entry Add(string id, string name, string from, List<string> rels, long expires, string clipId, bool image)
        {
            var folder = Path.Combine(Dir, id);
            var size = rels.Sum(r => { try { return new FileInfo(Path.Combine(folder, r)).Length; } catch { return 0L; } });
            var files = new JsonArray(); foreach (var r in rels) files.Add(r);
            var e = new JsonObject { ["id"] = id, ["name"] = name, ["from"] = from, ["at"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), ["expires"] = expires, ["files"] = files, ["image"] = image, ["size"] = size };
            if (clipId != null) e["clip"] = clipId;
            lock (gate) { var a = Load(); a.Add(e); Save(a); }
            Change();
            return new Entry { Id = id, Name = name, From = from, Folder = folder, Files = rels };
        }

        static JsonObject Get(string id) { lock (gate) return Each(Load()).FirstOrDefault(x => S(x, "id") == id); }
        public static string ClipEntry(string clipId) { lock (gate) return Each(Load()).Where(x => S(x, "clip") == clipId).Select(x => S(x, "id")).FirstOrDefault(); }

        public static JsonArray List()
        {
            var o = new JsonArray();
            lock (gate)
                foreach (var e in Each(Load()).Where(x => x["moved"]?.GetValueKind() != JsonValueKind.True).OrderByDescending(x => L(x, "at")))
                    o.Add(new JsonObject { ["id"] = S(e, "id"), ["name"] = S(e, "name"), ["size"] = L(e, "size"), ["from"] = S(e, "from"), ["at"] = L(e, "at"),
                        ["expires"] = L(e, "expires"), ["files"] = (e["files"] as JsonArray)?.Count ?? 1, ["image"] = e["image"]?.GetValueKind() == JsonValueKind.True });
            return o;
        }

        public static void Remove(string id)
        {
            lock (gate) { var a = Load(); var keep = new JsonArray(); foreach (var e in Each(a).Where(x => S(x, "id") != id).ToList()) { a.Remove(e); keep.Add(e); } Save(keep); }
            try { Directory.Delete(Path.Combine(Dir, id), true); } catch { }
            Change();
        }

        public static void DropClip(string clipId) { var id = ClipEntry(clipId); if (id != null) Remove(id); }

        /// <summary>Expired entries go; folders the index doesn't know (interrupted transfers, older app versions) after a day.</summary>
        public static void Sweep()
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            List<JsonObject> all; lock (gate) all = Each(Load()).ToList();
            foreach (var e in all) { var x = L(e, "expires"); if (x > 0 && x < now) Remove(S(e, "id")); }
            // files kept for the removed local-network sharing (versions with Nearby)
            try { var outbox = Path.Combine(Config.Dir, "outbox"); if (Directory.Exists(outbox)) Directory.Delete(outbox, true); } catch { }
            var known = all.Select(e => S(e, "id")).ToHashSet();
            if (!Directory.Exists(Dir)) return;
            foreach (var d in Directory.GetDirectories(Dir))
                try { if (!known.Contains(Path.GetFileName(d)) && Directory.GetCreationTimeUtc(d) < DateTime.UtcNow.AddDays(-1)) Directory.Delete(d, true); } catch { }
        }

        public static List<string> Paths(string id)
        {
            var e = Get(id);
            if (e == null) return new List<string>();
            var folder = Path.Combine(Dir, id);
            return (e["files"] as JsonArray ?? new JsonArray()).Select(n => Path.Combine(folder, (string)n)).Where(File.Exists).ToList();
        }

        /// <summary>The top level items of an entry (files, or the first folder of a group) as they would be pasted.</summary>
        public static List<string> TopItems(string folder, IEnumerable<string> rels) =>
            rels.Select(r => Path.Combine(folder, r.Split('\\', '/')[0])).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

        /// <summary>
        /// Moves the entry into the owner's folder (kept for good). Returns the new top level paths. With
        /// keepEntry (photos still on the clipboard) the files are copied and the entry is just marked as moved.
        /// </summary>
        public static List<string> Move(string id, bool keepEntry = false)
        {
            var e = Get(id) ?? throw new IOException("That file is gone");
            var folder = Path.Combine(Dir, id);
            var rels = (e["files"] as JsonArray ?? new JsonArray()).Select(n => (string)n).ToList();
            var target = Config.MoveFolder;
            Directory.CreateDirectory(target);
            var result = new List<string>();
            foreach (var top in TopItems(folder, rels))
            {
                var dest = Unique(Path.Combine(target, Path.GetFileName(top)));
                if (Directory.Exists(top)) { if (keepEntry) CopyDir(top, dest); else Directory.Move(top, dest); }
                else if (File.Exists(top)) { if (keepEntry) File.Copy(top, dest); else MoveFile(top, dest); }
                else continue;
                result.Add(dest);
            }
            if (keepEntry) { lock (gate) { var a = Load(); var x = Each(a).FirstOrDefault(y => S(y, "id") == id); if (x != null) x["moved"] = true; Save(a); } Change(); }
            else Remove(id);
            return result;
        }

        static void MoveFile(string from, string to)
        {
            try { File.Move(from, to); }
            catch (IOException) { File.Copy(from, to); File.Delete(from); }   // another drive
        }

        static void CopyDir(string from, string to)
        {
            Directory.CreateDirectory(to);
            foreach (var f in Directory.GetFiles(from)) File.Copy(f, Path.Combine(to, Path.GetFileName(f)));
            foreach (var d in Directory.GetDirectories(from)) CopyDir(d, Path.Combine(to, Path.GetFileName(d)));
        }

        public static string Unique(string path)
        {
            if (!File.Exists(path) && !Directory.Exists(path)) return path;
            var dir = Path.GetDirectoryName(path); var name = Path.GetFileNameWithoutExtension(path); var ext = Path.GetExtension(path);
            for (int i = 2; ; i++) { var p = Path.Combine(dir, $"{name} ({i}){ext}"); if (!File.Exists(p) && !Directory.Exists(p)) return p; }
        }

        /// <summary>A relative path that is safe on Windows and stays inside the entry's folder.</summary>
        public static string SafeRel(string name, string fallback)
        {
            var bad = Path.GetInvalidFileNameChars();
            var parts = (name ?? "").Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries)
                .Where(p => p != "." && p != "..")
                .Select(p => new string(p.Select(ch => bad.Contains(ch) ? '_' : ch).ToArray()).Trim().TrimEnd('.'))
                .Select(p => p.Length > 120 ? p.Substring(0, 120) : p)
                .Where(p => p.Length > 0).ToArray();
            return parts.Length == 0 ? fallback : Path.Combine(parts);
        }
    }
}
