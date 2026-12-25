interface ServerlessRequest {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  url?: string;
}

interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  setHeader: (name: string, value: string) => void;
  send: (body: string) => void;
  end: (body?: string) => void;
}

const DEFAULT_PIPED_INSTANCES = [
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.in.projectsegfau.lt',
  'https://pipedapi.tokhmi.xyz',
];

function getQueryParam(req: ServerlessRequest, key: string): string {
  if (req.query && key in req.query) {
    const val = req.query[key];
    return Array.isArray(val) ? val[0] || '' : val || '';
  }
  if (req.url) {
    const parsed = new URL(req.url, 'https://auralis.local');
    return parsed.searchParams.get(key) || '';
  }
  return '';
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
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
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
    clearTimeout(timeout);
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;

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
    clearTimeout(timeout);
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
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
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
      clearTimeout(timeout);
      if (!res.ok) continue;

      const data = (await res.json()) as {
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
      clearTimeout(timeout);
    }
  }
  return null;
}

export default async function handler(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 's-maxage=90, stale-while-revalidate=240');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const action = getQueryParam(req, 'action');
  const q = getQueryParam(req, 'q');
  const id = getQueryParam(req, 'id');
  const customBase = getQueryParam(req, 'base').replace(/\/+$/, '');

  // 1) Primary: Direct YouTube InnerTube API
  if (action === 'search' && q) {
    const itRes = await innertubeSearch(q);
    if (itRes && itRes.items.length > 0) {
      res.setHeader('X-Auralis-Instance', 'innertube-web');
      res.status(200).send(JSON.stringify(itRes));
      return;
    }
  } else if (action === 'streams' && id) {
    const itStreams = await innertubeStreams(id);
    if (itStreams) {
      res.setHeader('X-Auralis-Instance', 'innertube-player');
      res.status(200).send(JSON.stringify(itStreams));
      return;
    }
  } else {
    res.status(400).send(
      JSON.stringify({
        error: 'Invalid parameters. Expected ?action=search&q=... or ?action=streams&id=...',
      }),
    );
    return;
  }

  // 2) Secondary Fallback: Public Piped API instances
  const path =
    action === 'search'
      ? `/search?q=${encodeURIComponent(q)}&filter=music_songs`
      : `/streams/${encodeURIComponent(id)}`;

  const candidates = customBase
    ? [customBase, ...DEFAULT_PIPED_INSTANCES.filter((i) => i !== customBase)]
    : DEFAULT_PIPED_INSTANCES;

  const errors: string[] = [];

  for (const base of candidates) {
    if (!/^https?:\/\//i.test(base)) continue;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const upstream = await fetch(`${base}${path}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!upstream.ok) {
        errors.push(`${base}: HTTP ${upstream.status}`);
        continue;
      }

      const body = await upstream.text();
      if (!body.trim().startsWith('{') && !body.trim().startsWith('[')) {
        errors.push(`${base}: non-JSON body`);
        continue;
      }

      res.setHeader('X-Auralis-Instance', base);
      res.status(200).send(body);
      return;
    } catch (err) {
      clearTimeout(timeout);
      errors.push(`${base}: ${err instanceof Error ? err.message : 'network error'}`);
    }
  }

  res.status(502).send(
    JSON.stringify({
      error: 'InnerTube and all Piped API instances failed',
      details: errors,
    }),
  );
}
