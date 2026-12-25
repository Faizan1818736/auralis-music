# Auralis

Personal mobile-first music streaming app built with Vite, React, TypeScript, Tailwind CSS v4, `lucide-react`, and `crypto-js` — zero manual API keys or separate backend deployments required.

## Features

- **Zero-Setup Hybrid Music Engine**
  - Built-in `/api/saavn` proxy (Vite dev proxy + Vercel serverless function `api/saavn.ts`) with local DES-ECB decryption (`crypto-js`) for 320 kbps streams (`_320.mp4` → `_160.mp4` → `_96.mp4` fallback) and `500x500` artwork upgrades.
  - Built-in `/api/yt` proxy (Vite dev middleware + Vercel serverless function `api/yt.ts`) rotating through public Piped API instances for YouTube covers, remixes, and lo-fi audio streams.
  - Smart Mix unified search (`All (Smart Mix)` | `JioSaavn 320k` | `YouTube`) with automatic bitrate downgrade and cross-provider fallback.
- **Liquid Frosted Glass & 5 Instant Themes**
  - `Adaptive` (default — extracts vibrant palette from active album art via offscreen canvas), `Emerald Luxe`, `iOS Sapphire`, `Vinyl Gold`, and `Amethyst Mist`.
  - Switchable Glass Mode: `Crystal`, `Frosted`, and `Solid OLED`.
  - GPU-friendly ambient glow mesh drifting via `translate3d`.
- **Full-Screen Now Playing Sheet & Live Synced Lyrics**
  - iOS spring sheet dismissible via drag handle, chevron, or swipe down.
  - Cover art spring scale animation, interactive scrub bar, Shuffle / Repeat, Queue drawer (reorder/remove + auto-related Up Next).
  - Live LRC synced lyrics from LRCLIB with smooth centered auto-scroll and tap-to-seek.
  - OS / lockscreen controls via `navigator.mediaSession`.
- **Local Library**
  - Liked Songs, custom playlists (create/rename/delete/add/remove), recent plays, and search history persisted in `localStorage`.

## Run Locally

```bash
npm install
npm run dev
```

## Build & Deploy (Vercel)

```bash
npm run build
```

Push to GitHub and import into Vercel — `api/saavn.ts`, `api/yt.ts`, and `vercel.json` work automatically with zero extra setup.
