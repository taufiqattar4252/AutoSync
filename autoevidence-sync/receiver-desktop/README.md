# AutoEvidence Sync — Desktop Tray App

System-tray / menu-bar desktop wrapper for the AutoEvidence Sync receiver. End users do not need to open a terminal or run Node.js manually.

## Development Run

```bash
cd receiver-desktop
npm install
npm start
```

- A tray / menu-bar icon appears immediately and starts the receiver on port `8787`.
- Right-click (or click on macOS) the tray icon to open the dashboard (`http://localhost:8787`), show the Pairing QR window, open the recordings folder, start/stop the receiver, or toggle **Launch at Login**.

## Building Installers

Installers are written to `receiver-desktop/dist-installer/`:

- **Windows (per-user NSIS, installs into `%LOCALAPPDATA%` with no admin prompt):**
  ```powershell
  cd receiver-desktop
  npm install
  npm run dist:win
  ```
- **macOS (DMG):**
  ```bash
  cd receiver-desktop
  npm install
  npm run dist:mac
  ```

## Data & Logs Location (`userData`)

Runtime configuration (`config.json`), pairing/device/recording state (`data/`), temporary upload chunks (`data/tmp/`), and desktop logs (`app.log`) are stored in Electron's `userData` directory:

- **Windows:** `%APPDATA%\AutoEvidence Sync\` (e.g. `C:\Users\<user>\AppData\Roaming\AutoEvidence Sync\`)
- **macOS:** `~/Library/Application Support/AutoEvidence Sync/`

Saved media defaults to `~/AutoEvidenceSync` (`C:\Users\<user>\AutoEvidenceSync` on Windows, `/Users/<user>/AutoEvidenceSync` on macOS) and can be changed in `config.json`.

## Launch at Login

- Toggle **Launch at Login** directly from the tray menu checkbox.
- On startup, Electron runs hidden in the system tray / menu bar (`openAsHidden: true`).

---

## Needs company IT approval

- **Windows Firewall (inbound TCP `8787`):** Company laptops often block inbound connections on **Domain** and **Public** network profiles. IT must deploy a Windows Defender Firewall rule permitting inbound **TCP port 8787** on local Wi-Fi/corporate networks so Android test phones can reach the receiver.
- **Code Signing Certificates:** Production Windows builds require an EV/OV Authenticode code-signing certificate, and macOS builds require an Apple Developer ID Application certificate plus notarization (`hardenedRuntime: true` once signed).
- **SmartScreen / Gatekeeper Warnings on Unsigned MVP Builds:** Unsigned Windows `.exe` installers trigger Windows Defender SmartScreen ("Windows protected your PC") and unsigned macOS `.dmg` builds trigger Gatekeeper ("cannot be opened because the developer cannot be verified").
- **Mass Deployment:** Roll out signed installers and firewall policies centrally via **Microsoft Intune** (Windows) or **Jamf Pro** (macOS).
