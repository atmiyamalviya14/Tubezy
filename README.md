# Tubezy — Max-Quality YouTube Downloader Website

A web-based YouTube downloader that fetches the **highest native video and audio quality available on YouTube** (up to 8K / 4K60 HDR) and merges them losslessly via `yt-dlp` and `ffmpeg`.

## Requirements

- **Node.js** 20+
- **yt-dlp** (`brew install yt-dlp`)
- **ffmpeg** (`brew install ffmpeg`)
- **cloudflared** (`brew install cloudflared`, for public Workers VPC tunnel hosting)

## Run Locally

```bash
npm install
npm start
```

Local URL: http://127.0.0.1:3456

## Public Deployment (Cloudflare Workers + VPC Tunnel)

Tubezy is deployed to **`https://tubezy.malviyaatmiya0.workers.dev`** using **Cloudflare Workers VPC** connected over a QUIC **Cloudflare Tunnel** (`tubezy-tunnel`) back to your local Mac (`127.0.0.1:3456`). Because YouTube extraction runs from your residential IP rather than a cloud datacenter IP, YouTube does not block requests as datacenter bots.

To keep the public URL online after a reboot, run both commands (in two terminal tabs):

```bash
npm start
npm run tunnel
```

To update the Cloudflare Worker proxy (`worker/`):

```bash
cd worker
cf deploy
```
