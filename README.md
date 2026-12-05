# Clipvault

**A private clipboard and encrypted vault for your own devices.**

Send text and files from a desktop to a phone or tablet, keep a short clipboard history, and store vault entries encrypted on the client. An optional password-protected drop box gives visitors a place to share files with you.

[Try the animated clipboard demo](https://project-workflow-demos.vercel.app/#clipvault)

[![Windows clipboard and Android inbox after a simulated transfer](docs/demo-preview.png)](https://project-workflow-demos.vercel.app/#clipvault)

## What runs where

| Component | Purpose |
| --- | --- |
| `server/` | Node.js server, web interface, SQLite state and file storage |
| `android/`, `ios/`, `windows/` | Native clients, share extensions and platform integrations |
| `share/` | Optional standalone drop box with a separate data volume |

## Start on your own machine

Install Docker with Compose, or use Node.js 24 and a writable data directory.

```sh
docker compose -f server/docker-compose.yml up --build -d
curl -fsS http://127.0.0.1:8080/healthz
```

Open [the web interface](http://127.0.0.1:8080). Open a second tab or independent browser session, give it another device name, then send sample text. In the vault panel, create a master password and store a test entry.

To start without Docker:

```sh
cd server
DATA_DIR="$PWD/.data" ALLOWED_HOSTS=localhost,127.0.0.1 node server.js
```

## Connect other devices

Put the server behind a private network or an authenticated reverse proxy before granting remote access. The clipboard API trusts that network boundary. Hostname checks help against DNS rebinding and do not authenticate users. Use HTTPS for the native clients, and set `ALLOWED_HOSTS` to the operator-owned hostname and `PUBLIC_ORIGIN` to the matching full origin. Keep the data directory and backups private.

| Client | Build and configure |
| --- | --- |
| Android | With JDK 17, Android SDK 36 and Gradle 8.14.3, run `gradle assembleDebug` in `android/`. Set the HTTPS server in Settings on the phone. |
| Windows | With .NET 10 SDK and the WebView2 Runtime, run `dotnet publish windows/Clipvault.csproj -c Release -r win-x64` from the repository root. Set the user environment variable `CLIPVAULT_URL` to your server before launching the built app. |
| iOS / iPadOS | On macOS with Xcode and XcodeGen, run `xcodegen` in `ios/`. Set `CLIPVAULT_SERVER_URL` for all three targets, choose your own Apple signing team and build the app and extensions together. |

Use the same server origin for all your devices. To use the server CLI remotely, set `CLIPVAULT_URL` before invoking `server/cli/cvkeys`.

## Optional drop box

Create a separate deployment from `share/`. Set `SHARE_HOST` to its HTTPS hostname, generate a unique `SHARE_SECRET` (for example with `openssl rand -hex 32`), and pipe a new visitor password into `node share/tools/hash.js` to generate `SHARE_PASSWORD_HASH`. Give the private server the same `SHARE_SECRET` and set `SHARE_URL` to the drop box’s public origin. Keep its volumes and network access separate, and enable the feature in the private server’s Settings only when needed.

Run the drop box tests with `node --test share/test/share.test.mjs`.

## License

A project-wide license has yet to be selected. Review the licenses of bundled dependencies and artwork when preparing a public release.
