# Privacy Policy — AI For EveryOne — SortBox E-Mail

**Last updated:** December 14, 2026

`AI For EveryOne — SortBox E-Mail` is an open-source, local-first application for Windows and Android. **The project and its maintainer do not operate any backend servers and do not collect, store, track, or transmit any user data.**

## 1. Data Stored Locally on Your Device

All application data stays exclusively on your own device (`%APPDATA%\AI For EveryOne — SortBox E-Mail\` on Windows, or app-private internal storage on Android with `android:allowBackup="false"`):

- **Encrypted Credentials:** Mail app passwords, OAuth2 tokens, and optional personal AI API keys are encrypted at rest using Windows DPAPI (`electron.safeStorage`) on Windows or hardware-backed **Android Keystore (`AES-256-GCM`)** on Android.
- **Local Email Header Cache:** To provide fast sender grouping and offline search (`SQLite` / `FTS5`), the application indexes email headers (`From`, `To`, `Subject`, `Date`, `Size`, flags, and `List-Unsubscribe`) locally. Message bodies are fetched on demand only when you open an email in the built-in Inbox reader, rendered through a sanitized HTML view that blocks remote tracking pixels and external images unless you explicitly click to load them.
- **Runtime Configuration (`runtime.json`, Windows only):** Stores only the local loopback MCP port (`127.0.0.1`) when you enable the optional PC MCP server.

You can delete all locally stored data at any time by removing your account in the app, uninstalling the Android app, or deleting the folder above on Windows.

## 2. Network Connections

The application **never sends telemetry, analytics, or crash reports**. Network requests occur solely at your explicit request to:

1. **Your configured email server (IMAP/SMTP over TLS)** to list folders, fetch headers or opened messages, apply a sorting plan you approved, or send messages/replies when you click Send.
2. **Microsoft OAuth2 (`login.microsoftonline.com`)** if you choose to authenticate an Outlook/Microsoft 365 account via OAuth2 PKCE.
3. **Your optional AI provider** if you explicitly enable built-in AI assistance (e.g., local Ollama on `127.0.0.1`, or Google Gemini / OpenAI-compatible API using your own API key) — only summarized sender domains/subject snippets are sent, never credentials.
4. **Local MCP clients (`127.0.0.1` loopback only)** if you manually enable the local MCP server. It is off by default and never binds to external network interfaces.
5. **Email Data Breach Check (`api.xposedornot.com`)** only when you manually click to verify an email address in the Leak Check tab — only the requested email address is sent over HTTPS, never passwords, tokens, or message contents.

## 3. Contact

Because the software is MIT-licensed and open source, all source code can be inspected directly at:
https://github.com/kaivinoux/SortBoxMCP
