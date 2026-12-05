using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Windows.Security.Credentials;

namespace Clipvault
{
    /// <summary>
    /// Windows Hello unlock for the vault, like the Android app's fingerprint unlock. A Windows Hello key
    /// (kept by the PC's TPM, usable only after face, fingerprint or PIN) signs a fixed random challenge; the
    /// RSA signature is always the same, so its hash is a secret only Windows Hello can produce. That secret
    /// wraps the raw vault key in hello.json in the install folder. The server never sees any of it.
    /// </summary>
    static class Hello
    {
        const string KeyName = "Clipvault vault";
        static string FileName => Path.Combine(Config.Dir, "hello.json");

        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);

        sealed class Saved { public string Challenge { get; set; } public string Nonce { get; set; } public string Ct { get; set; } public string Tag { get; set; } }

        public static bool Enabled => File.Exists(FileName);

        public static async Task<bool> Available()
        {
            try { return await KeyCredentialManager.IsSupportedAsync(); } catch { return false; }
        }

        /// <summary>Turns it on for this raw vault key (32 bytes). Asks for Windows Hello.</summary>
        public static async Task Enroll(byte[] raw)
        {
            var r = await Prompt(() => KeyCredentialManager.RequestCreateAsync(KeyName, KeyCredentialCreationOption.ReplaceExisting).AsTask());
            Check(r.Status);
            var challenge = RandomNumberGenerator.GetBytes(32);
            var wrap = await WrapKey(r.Credential, challenge);
            var nonce = RandomNumberGenerator.GetBytes(12);
            var ct = new byte[raw.Length];
            var tag = new byte[16];
            using (var g = new AesGcm(wrap, 16)) g.Encrypt(nonce, raw, ct, tag);
            Directory.CreateDirectory(Config.Dir);
            File.WriteAllText(FileName, JsonSerializer.Serialize(new Saved
            {
                Challenge = Convert.ToBase64String(challenge), Nonce = Convert.ToBase64String(nonce),
                Ct = Convert.ToBase64String(ct), Tag = Convert.ToBase64String(tag),
            }));
        }

        /// <summary>The raw vault key after Windows Hello. Errors: "cancelled", "invalidated" (Hello was reset), or a reason.</summary>
        public static async Task<byte[]> Unlock()
        {
            var s = JsonSerializer.Deserialize<Saved>(File.ReadAllText(FileName));
            var o = await KeyCredentialManager.OpenAsync(KeyName);
            if (o.Status == KeyCredentialStatus.NotFound) { Disable(); throw new Exception("invalidated"); }
            Check(o.Status);
            var wrap = await WrapKey(o.Credential, Convert.FromBase64String(s.Challenge));
            var ct = Convert.FromBase64String(s.Ct);
            var raw = new byte[ct.Length];
            try { using var g = new AesGcm(wrap, 16); g.Decrypt(Convert.FromBase64String(s.Nonce), ct, Convert.FromBase64String(s.Tag), raw); }
            catch (CryptographicException) { Disable(); throw new Exception("invalidated"); }
            return raw;
        }

        public static void Disable()
        {
            try { File.Delete(FileName); } catch { }
            try { _ = KeyCredentialManager.DeleteAsync(KeyName); } catch { }
        }

        static async Task<byte[]> WrapKey(KeyCredential cred, byte[] challenge)
        {
            var r = await Prompt(() => cred.RequestSignAsync(challenge.AsBuffer()).AsTask());
            Check(r.Status);
            var sig = r.Result.ToArray();
            var label = Encoding.UTF8.GetBytes("clipvault-hello-unlock\0");
            var all = new byte[label.Length + sig.Length];
            label.CopyTo(all, 0); sig.CopyTo(all, label.Length);
            return SHA256.HashData(all);
        }

        static void Check(KeyCredentialStatus s)
        {
            switch (s)
            {
                case KeyCredentialStatus.Success: return;
                case KeyCredentialStatus.UserCanceled:
                case KeyCredentialStatus.UserPrefersPassword: throw new Exception("cancelled");
                case KeyCredentialStatus.NotFound: throw new Exception("invalidated");
                case KeyCredentialStatus.SecurityDeviceLocked: throw new Exception("Windows Hello is locked after too many tries. Use the master password.");
                case KeyCredentialStatus.CredentialAlreadyExists: throw new Exception("A Windows Hello key already exists. Try again.");
                default: throw new Exception("Windows Hello said " + s);
            }
        }

        /// <summary>The Windows Hello dialog of a desktop app can open behind other windows: bring it to the front.</summary>
        static async Task<T> Prompt<T>(Func<Task<T>> op)
        {
            using var stop = new CancellationTokenSource();
            _ = Task.Run(async () =>
            {
                for (int i = 0; i < 40 && !stop.IsCancellationRequested; i++)
                {
                    var w = FindWindow("Credential Dialog Xaml Host", null);
                    if (w != IntPtr.Zero) { SetForegroundWindow(w); return; }
                    await Task.Delay(100);
                }
            });
            try { return await op(); } finally { stop.Cancel(); }
        }
    }
}
