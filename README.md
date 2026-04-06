> ⚠️ The following sample application is a personal, open-source project shared by the app creator and not an officially supported Zoom Communications, Inc. sample application. Zoom Communications, Inc., its employees and affiliates are not responsible for the use and maintenance of this application. Please use this sample application for inspiration, exploration and experimentation at your own risk and enjoyment. You may reach out to the app creator and broader Zoom Developer community on https://devforum.zoom.us/ for technical discussion and assistance, but understand there is no service level agreement support for this application. Thank you and happy coding!

> ⚠️ このサンプルのアプリケーションは、Zoom Communications, Inc.の公式にサポートされているものではなく、アプリ作成者が個人的に公開しているオープンソースプロジェクトです。Zoom Communications, Inc.とその従業員、および関連会社は、本アプリケーションの使用や保守について責任を負いません。このサンプルアプリケーションは、あくまでもインスピレーション、探求、実験のためのものとして、ご自身の責任と楽しみの範囲でご活用ください。技術的な議論やサポートが必要な場合は、アプリ作成者やZoom開発者コミュニティ（ https://devforum.zoom.us/ ）にご連絡いただけますが、このアプリケーションにはサービスレベル契約に基づくサポートがないことをご理解ください。

# RTMS Transcript Logger

Capture real-time Zoom meeting transcripts via RTMS and view them in a browser.

## Quick Start (Local)

```bash
npm install
cp .env.example .env   # Fill in your credentials
node index.js
```

Open `http://localhost:3000` to see the transcript UI.

For local development, expose with ngrok: `ngrok http 3000`

## Deploy to Google Cloud Run

### Prerequisites

- [gcloud CLI](https://cloud.google.com/sdk/docs/install) installed and authenticated
- A GCP project with Cloud Run API enabled

### Steps

1. Set your GCP project:

```bash
gcloud config set project YOUR_PROJECT_ID
```

2. Deploy directly from source (Cloud Build + Cloud Run):

```bash
gcloud run deploy rtms-transcript-logger \
  --source . \
  --region asia-northeast1 \
  --allow-unauthenticated \
  --set-env-vars "ZOOM_CLIENT_ID=xxx,ZOOM_CLIENT_SECRET=xxx,ZOOM_SECRET_TOKEN=xxx,WEBHOOK_PATH=/webhook"
```

3. Copy the deployed URL (e.g. `https://rtms-transcript-logger-xxxxx.a.run.app`)

4. In your [Zoom App on the Marketplace](https://marketplace.zoom.us/), set the webhook URL to:

```
https://rtms-transcript-logger-xxxxx.a.run.app/webhook
```

5. Open the same URL in your browser to see the transcript UI.

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `ZOOM_SECRET_TOKEN` | Yes | Secret token for webhook URL validation |
| `ZOOM_CLIENT_ID` | Yes | Your Zoom app's Client ID |
| `ZOOM_CLIENT_SECRET` | Yes | Your Zoom app's Client Secret |
| `PORT` | No | Server port (default: 3000, auto-set by Cloud Run) |
| `WEBHOOK_PATH` | No | Webhook endpoint path (default: `/webhook`) |

## How It Works

1. Server starts and initializes RTMSManager subscribing to transcript media
2. WebhookManager listens for Zoom `meeting.rtms_started` / `meeting.rtms_stopped` events
3. RTMSManager establishes WebSocket connections and authenticates with Zoom RTMS
4. Transcript data is emitted in real-time as participants speak
5. The browser UI receives transcripts and logs via Server-Sent Events (SSE)

## Web UI

The app serves a minimal web interface at the root URL with two panes:

- **Top**: Live transcript (speaker name + text)
- **Bottom**: RTMS connection logs

Transcript and log data are ephemeral — they exist only while the browser tab is open.

## Key Files

| File | Purpose |
|------|---------|
| `index.js` | Application entry point — Express server, SSE, webhook, RTMS events |
| `public/index.html` | Browser UI for transcript and log display |
| `RTMSManager.js` | RTMS connection orchestration (singleton) |
| `WebhookManager.js` | Zoom webhook handler and validation |

## Troubleshooting

**No transcripts appearing**
- Check that your Zoom app has RTMS scopes enabled
- Ensure the webhook URL is correctly configured and accessible
- Verify credentials in environment variables

**Connection issues on Cloud Run**
- Confirm `--allow-unauthenticated` is set (Zoom webhooks cannot authenticate)
- Check Cloud Run logs in Log Explorer for errors
- Ensure the Cloud Run service URL matches the webhook URL in your Zoom app
