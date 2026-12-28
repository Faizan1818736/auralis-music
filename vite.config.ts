import { execSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function resolveBuildTag(): string {
  if (process.env.VITE_BUILD_TAG) return process.env.VITE_BUILD_TAG;
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim() || 'dev';
  } catch {
    return new Date().toISOString().slice(5, 16).replace(/[-T:]/g, '');
  }
}

const AURALIS_BUILD_TAG = resolveBuildTag();

const DEFAULT_PIPED_INSTANCES = [
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.in.projectsegfau.lt',
  'https://pipedapi.tokhmi.xyz',
];

const ALLOWED_STREAM_SUFFIXES = [
  'saavncdn.com',
  'googlevideo.com',
  'jiosaavn.com',
  'private.coffee',
  'adminforge.de',
  'projectsegfau.lt',
  'tokhmi.xyz',
];

function isAllowedStreamUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const ok =
      ALLOWED_STREAM_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`)) ||
      host.startsWith('pipedapi.') ||
      host.startsWith('pipedproxy-');
    return ok ? parsed : null;
  } catch {
    return null;
  }
}

function parseDurationText(text?: string): number {
  if (!text) return 0;
  const parts = text.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

async function innertubeSearch(query: string): Promise<{ items: unknown[] } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const upstream = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20241126.01.00',
            hl: 'en',
            gl: 'US',
          },
        },
        query,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!upstream.ok) return null;
    const data = (await upstream.json()) as Record<string, unknown>;
    const items: unknown[] = [];
    const seen = new Set<string>();

    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object' || items.length >= 18) return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      const obj = node as Record<string, unknown>;
      if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
        const vr = obj.videoRenderer as Record<string, unknown>;
        const videoId = typeof vr.videoId === 'string' ? vr.videoId : '';
        if (videoId && !seen.has(videoId)) {
          seen.add(videoId);
          const titleObj = vr.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
          const title = titleObj?.runs?.map((r) => r.text || '').join('') || titleObj?.simpleText || '';
          const ownerObj = vr.ownerText as { runs?: Array<{ text?: string }> } | undefined;
          const shortOwner = vr.shortBylineText as { runs?: Array<{ text?: string }> } | undefined;
          const uploaderName = ownerObj?.runs?.[0]?.text || shortOwner?.runs?.[0]?.text || 'YouTube';
          const lenObj = vr.lengthText as { simpleText?: string } | undefined;
          const duration = parseDurationText(lenObj?.simpleText);
          const thumbObj = vr.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined;
          const thumbs = thumbObj?.thumbnails || [];
          const thumbnail = thumbs.length > 0 ? thumbs[thumbs.length - 1].url || '' : '';

          if (title) {
            items.push({
              url: `/watch?v=${videoId}`,
              type: 'stream',
              title,
              uploaderName,
              thumbnail: thumbnail.startsWith('//') ? `https:${thumbnail}` : thumbnail,
              duration,
            });
          }
        }
        return;
      }
      for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') walk(val);
      }
    };

    walk(data);
    return items.length > 0 ? { items } : null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function innertubeStreams(videoId: string): Promise<Record<string, unknown> | null> {
  const clients = [
    {
      name: 'ANDROID_VR',
      ua: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.65.10',
        androidSdkVersion: 32,
        hl: 'en',
        gl: 'IN',
      },
    },
    {
      name: 'IOS',
      ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)',
      client: {
        clientName: 'IOS',
        clientVersion: '20.10.4',
        deviceModel: 'iPhone16,2',
        hl: 'en',
        gl: 'IN',
      },
    },
    {
      name: 'ANDROID',
      ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
      client: {
        clientName: 'ANDROID',
        clientVersion: '20.10.38',
        androidSdkVersion: 34,
        hl: 'en',
        gl: 'IN',
      },
    },
  ];

  for (const cfg of clients) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const upstream = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': cfg.ua,
          'Accept-Language': 'en-IN,en;q=0.9',
        },
        body: JSON.stringify({
          context: { client: cfg.client },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!upstream.ok) continue;

      const data = (await upstream.json()) as {
        videoDetails?: {
          title?: string;
          author?: string;
          lengthSeconds?: string;
          thumbnail?: { thumbnails?: Array<{ url?: string }> };
        };
        streamingData?: {
          adaptiveFormats?: Array<{
            url?: string;
            itag?: number;
            mimeType?: string;
            bitrate?: number;
            averageBitrate?: number;
          }>;
        };
      };

      const formats = data.streamingData?.adaptiveFormats || [];
      const audioStreams = formats
        .filter((f) => f.url && (f.mimeType || '').startsWith('audio/'))
        .map((f) => {
          const mime = f.mimeType || 'audio/mp4';
          const isMp4 = mime.includes('mp4');
          const codecMatch = mime.match(/codecs="([^"]+)"/i);
          return {
            url: f.url!,
            itag: f.itag,
            mimeType: mime,
            bitrate: f.averageBitrate || f.bitrate || 0,
            format: isMp4 ? 'M4A' : 'WEBM',
            codec: codecMatch?.[1] || '',
          };
        });

      if (audioStreams.length > 0) {
        const thumbs = data.videoDetails?.thumbnail?.thumbnails || [];
        return {
          title: data.videoDetails?.title || '',
          uploader: data.videoDetails?.author || 'YouTube',
          duration: Number(data.videoDetails?.lengthSeconds || 0) || 0,
          thumbnailUrl: thumbs.length > 0 ? thumbs[thumbs.length - 1].url || '' : '',
          audioStreams,
          userAgent: cfg.ua,
          provider: `InnerTube · ${cfg.name}`,
        };
      }
    } catch {
      clearTimeout(timer);
    }
  }
  return null;
}

function auralisDevProxiesPlugin(): Plugin {
  return {
    name: 'auralis-dev-proxies',
    configureServer(server) {
      // 1) Range-supporting Audio Stream Proxy (/api/stream?url=...)
      server.middlewares.use('/api/stream', async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, Content-Type');

        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        const incoming = new URL(req.url || '/', 'http://localhost');
        const rawTarget = incoming.searchParams.get('url') || '';
        if (!rawTarget) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Missing url parameter' }));
          return;
        }

        const target = isAllowedStreamUrl(rawTarget);
        if (!target) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Host not permitted by stream proxy' }));
          return;
        }

        try {
          const headers: Record<string, string> = {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
            Accept: '*/*',
          };

          const range = req.headers.range;
          if (typeof range === 'string') headers.Range = range;

          if (target.hostname.endsWith('saavncdn.com') || target.hostname.endsWith('jiosaavn.com')) {
            headers.Referer = 'https://www.jiosaavn.com/';
            headers.Origin = 'https://www.jiosaavn.com';
          } else if (target.hostname.endsWith('googlevideo.com')) {
            headers.Referer = 'https://www.youtube.com/';
            headers.Origin = 'https://www.youtube.com';
          }

          const upstream = await fetch(target.toString(), {
            method: req.method === 'HEAD' ? 'HEAD' : 'GET',
            headers,
            redirect: 'follow',
          });

          res.statusCode = upstream.status;
          res.setHeader('Content-Type', upstream.headers.get('content-type') || 'audio/mp4');
          res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
          const cl = upstream.headers.get('content-length');
          const cr = upstream.headers.get('content-range');
          if (cl) res.setHeader('Content-Length', cl);
          if (cr) res.setHeader('Content-Range', cr);

          if (req.method === 'HEAD') {
            res.end();
            return;
          }

          if (upstream.body) {
            const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
            nodeStream.on('error', () => {
              try {
                res.end();
              } catch {
                // ignore
              }
            });
            nodeStream.pipe(res);
          } else {
            res.end();
          }
        } catch (err) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: 'Stream proxy upstream failed',
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      });

      // 2) YouTube InnerTube + Piped Proxy (/api/yt)
      server.middlewares.use('/api/yt', async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');

        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        const url = new URL(req.url || '/', 'http://localhost');
        const action = url.searchParams.get('action') || '';
        const q = url.searchParams.get('q') || '';
        const id = url.searchParams.get('id') || '';
        const customBase = (url.searchParams.get('base') || '').replace(/\/+$/, '');

        // Primary: YouTube InnerTube direct
        if (action === 'search' && q) {
          const itSearch = await innertubeSearch(q);
          if (itSearch && itSearch.items.length > 0) {
            res.statusCode = 200;
            res.setHeader('X-Auralis-Instance', 'innertube-web');
            res.end(JSON.stringify(itSearch));
            return;
          }
        } else if (action === 'streams' && id) {
          const itStreams = await innertubeStreams(id);
          if (itStreams) {
            res.statusCode = 200;
            res.setHeader('X-Auralis-Instance', 'innertube-player');
            res.end(JSON.stringify(itStreams));
            return;
          }
        } else {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Invalid action. Use ?action=search&q=... or ?action=streams&id=...' }));
          return;
        }

        // Secondary fallback: rotating Piped API instances
        const candidates = customBase
          ? [customBase, ...DEFAULT_PIPED_INSTANCES.filter((b) => b !== customBase)]
          : DEFAULT_PIPED_INSTANCES;
        const path =
          action === 'search'
            ? `/search?q=${encodeURIComponent(q)}&filter=music_songs`
            : `/streams/${encodeURIComponent(id)}`;

        const errors: string[] = [];
        for (const base of candidates) {
          if (!/^https?:\/\//i.test(base)) continue;
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          try {
            const upstream = await fetch(`${base}${path}`, {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
                Accept: 'application/json',
              },
              signal: controller.signal,
            });
            clearTimeout(timer);
            if (!upstream.ok) {
              errors.push(`${base}: HTTP ${upstream.status}`);
              continue;
            }
            const text = await upstream.text();
            if (!text.trim().startsWith('{') && !text.trim().startsWith('[')) {
              errors.push(`${base}: non-JSON response`);
              continue;
            }
            res.statusCode = 200;
            res.setHeader('X-Auralis-Instance', base);
            res.end(text);
            return;
          } catch (err) {
            clearTimeout(timer);
            errors.push(`${base}: ${err instanceof Error ? err.message : 'failed'}`);
          }
        }

        res.statusCode = 502;
        res.end(JSON.stringify({ error: 'InnerTube and all Piped instances unavailable', details: errors }));
      });
    },
  };
}

export default defineConfig({
  define: {
    __AURALIS_BUILD_TAG__: JSON.stringify(AURALIS_BUILD_TAG),
  },
  plugins: [react(), tailwindcss(), auralisDevProxiesPlugin()],
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api/saavn': {
        target: 'https://www.jiosaavn.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/saavn/, '/api.php'),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          Referer: 'https://www.jiosaavn.com/',
          Origin: 'https://www.jiosaavn.com',
          Accept: 'application/json, text/plain, */*',
          Cookie: 'L=english%2Chindi; gdpr_acceptance=true; DL=english',
        },
      },
    },
  },
});
