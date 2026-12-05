# AutoEvidence Sync (Laptop Receiver + Dashboard)

Minimal local Wi-Fi evidence sync receiver and web dashboard. A paired Android phone automatically uploads screen recordings and screenshots over local Wi-Fi to this laptop, with no cloud required.

## Folder Structure

```text
autoevidence-sync/
├── receiver/    # Node.js + Express file receiver & REST API (port 8787)
├── dashboard/   # React + Vite + Tailwind CSS web dashboard (builds to dashboard/dist)
└── README.md
```

## Prerequisites

- **Node.js 20+** (and `npm`)
- **Firewall rule:** Allow inbound **TCP port 8787** on this laptop's firewall (Windows Defender Firewall or macOS Firewall) so the Android phone on the same Wi-Fi network can reach the receiver.

## Installation

Install dependencies in both packages:

```bash
cd receiver
npm install

cd ../dashboard
npm install
```

## Running the App

1. Build the dashboard (outputs to `dashboard/dist`):

```bash
cd dashboard
npm run build
```

2. Start the receiver:

```bash
cd ../receiver
npm start
```

For development auto-reload on receiver changes:

```bash
npm run dev
```

On startup, the receiver prints a pairing QR code and pairing JSON in the terminal, and serves the dashboard at:

- `http://localhost:8787`

Files are saved under the `saveRoot` configured in `receiver/config.json` (default `~/AutoEvidenceSync`):

```text
~/AutoEvidenceSync/<employeeId>/<YYYY>/<MonthName>/<videos|images>/<timestamp>_<originalName>
```

---

## Testing with `curl`

### 1. Pair a test device (`POST /pair`)

Copy the `token` printed in the receiver terminal (or from `receiver/data/pairing.json`), then run:

**Windows PowerShell** (use `curl.exe`, because `curl` is an alias for `Invoke-WebRequest`, and pipe JSON via `--data-binary "@-"` so quotes aren't stripped):

```powershell
@{ token = "<PAIRING_TOKEN>"; deviceName = "Pixel 8 Test"; deviceId = "pixel-8-001" } |
  ConvertTo-Json -Compress |
  curl.exe -X POST http://localhost:8787/pair -H "Content-Type: application/json" --data-binary "@-"
```

**macOS / Linux:**

```bash
curl -X POST http://localhost:8787/pair \
  -H "Content-Type: application/json" \
  -d '{"token":"<PAIRING_TOKEN>","deviceName":"Pixel 8 Test","deviceId":"pixel-8-001"}'
```

Response:

```json
{"ok":true,"deviceToken":"<DEVICE_TOKEN>"}
```

### 2. Compute SHA-256 and Upload a file (`POST /upload`)

Replace `<DEVICE_TOKEN>` with the `deviceToken` returned from `/pair`, and point to a sample `.png`, `.jpg`, `.mp4`, or `.webm` file.

**Windows PowerShell:**

```powershell
$file = "C:\path\to\screenshot.png"
$sha256 = (Get-FileHash -Path $file -Algorithm SHA256).Hash.ToLower()
$capturedAt = (Get-Date).ToUniversalTime().ToString("o")

curl.exe -X POST http://localhost:8787/upload `
  -H "Authorization: Bearer <DEVICE_TOKEN>" `
  -F "file=@$file;type=image/png" `
  -F "sha256=$sha256" `
  -F "deviceId=pixel-8-001" `
  -F "originalName=screenshot.png" `
  -F "mediaType=image" `
  -F "capturedAt=$capturedAt"
```

**macOS:**

```bash
FILE="/path/to/screenshot.png"
SHA256=$(shasum -a 256 "$FILE" | awk '{print $1}')
CAPTURED_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

curl -X POST http://localhost:8787/upload \
  -H "Authorization: Bearer <DEVICE_TOKEN>" \
  -F "file=@$FILE;type=image/png" \
  -F "sha256=$SHA256" \
  -F "deviceId=pixel-8-001" \
  -F "originalName=screenshot.png" \
  -F "mediaType=image" \
  -F "capturedAt=$CAPTURED_AT"
```

Expected response:

```json
{"ok":true,"id":"<recording-uuid>"}
```

Open `http://localhost:8787` in your browser to see the uploaded file on the dashboard.

