# Metrivo Desktop

The Windows installer offers two deployment modes:

- **Local on this computer** starts a private PostgreSQL database and the API
  on loopback addresses. Before creating its database, the first run requires
  an internet connection to request a six-digit code sent to the configured
  owner email. The code expires after five minutes and is single-use. After
  online verification, the device stores a signed offline license and can work
  without internet. Deleting the app data requires a new email code. After
  activation, a separate setup page asks for the shop and branch names and the
  local store-owner account. The owner chooses a unique username, email, and a
  password of at least six characters. Metrivo creates the local database,
  restarts, and then opens the sign-in page. Desktop windows share the signed-in
  session, so opening another cashier does not require signing in again. It
  creates a local shop directly, without a platform subscription or trial.
  Local data is stored under the current Windows user's application data and
  is not shared with other devices.
- **Server** connects to an existing Metrivo deployment over HTTPS. Local
  development URLs are also accepted; users sign in with their server account.

The deployment choice appears the first time Metrivo opens after installation.
The local database and API stop when Metrivo closes and restart when it opens.
Uninstalling the desktop app does not remove its data. Back up the entire
`%APPDATA%\Metrivo` folder, including both `config.json` and `database`, before
replacing or moving a computer; keep the backup private because the config
contains local database credentials.

Build the distributable from the repository root on Windows x64:

```powershell
$env:METRIVO_ACTIVATION_API_URL = "https://your-public-api.example.com"
npm run desktop:win
```

The activation-only public API must be deployed before building the installer.
Configure these secrets on the API host (never in the desktop app or
repository):
`ACTIVATION_OWNER_EMAIL`, `ACTIVATION_OTP_PEPPER` (at least 32 bytes),
`ACTIVATION_SIGNING_PRIVATE_KEY_PEM`, `ACTIVATION_MAIL_WEBHOOK_URL`, and
`ACTIVATION_MAILER_SHARED_SECRET`. The mail URL and matching shared secret are
configured in a Google Apps Script relay; see
`apps/api/scripts/google-apps-script/README.md`. The Ed25519 private key must match
`apps/desktop/src/activation-public.pem`; keep it only in the API host's secret
store and the existing owner-side key backup. Use a dedicated activation
database and apply only the activation challenge table SQL documented in
`apps/api/README.md`; the other API migrations are not ready for deployment.

Before building the first distributable, create the offline activation key pair
once:

```powershell
npm run desktop:license:keygen
```

The public key is written to `apps/desktop/src/activation-public.pem` and is
included in the app. The private key is stored under
`%LOCALAPPDATA%\Metrivo\activation-private.pem`; it is not included in the
installer. Configure the matching private key as
`ACTIVATION_SIGNING_PRIVATE_KEY_PEM` in the API host's secret manager. Keep a
secure backup and never copy the private key to a customer computer. Server
mode does not use Local activation.

The installer can be installed from USB, but Local mode needs an internet
connection for its first email-code verification. It works offline after the
signed device license is saved. This device binding is a practical license
check, not tamper-proof DRM: a computer administrator can modify software
running on that computer.

The build prepares the production API and web assets and includes PostgreSQL
17 for Windows x64. The resulting installer is written to
`apps/desktop/release`.
