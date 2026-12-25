import { Readable } from 'node:stream';

interface ServerlessRequest {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
}

interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  statusCode?: number;
  setHeader: (name: string, value: string) => void;
  send: (body: string) => void;
  end: (body?: string | Buffer) => void;
}

const ALLOWED_HOST_SUFFIXES = [
  'saavncdn.com',
  'googlevideo.com',
  'jiosaavn.com',
  'kavin.rocks',
  'private.coffee',
  'adminforge.de',
  'projectsegfau.lt',
  'tokhmi.xyz',
];

function isAllowedHost(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const ok = ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
      || host.startsWith('pipedapi.')
      || host.startsWith('pipedproxy-');
    return ok ? parsed : null;
  } catch {
    return null;
  }
}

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

export default async function handler(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const rawTarget = getQueryParam(req, 'url');
  if (!rawTarget) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(400).send(JSON.stringify({ error: 'Missing url parameter' }));
    return;
  }

  const target = isAllowedHost(rawTarget);
  if (!target) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(403).send(JSON.stringify({ error: 'Host not permitted by stream proxy' }));
    return;
  }

  try {
    const upstreamHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      Accept: '*/*',
    };

    const rangeHeader = req.headers?.range || req.headers?.Range;
    if (rangeHeader) {
      upstreamHeaders.Range = Array.isArray(rangeHeader) ? rangeHeader[0] : rangeHeader;
    }

    if (target.hostname.endsWith('saavncdn.com') || target.hostname.endsWith('jiosaavn.com')) {
      upstreamHeaders.Referer = 'https://www.jiosaavn.com/';
      upstreamHeaders.Origin = 'https://www.jiosaavn.com';
    } else if (target.hostname.endsWith('googlevideo.com')) {
      upstreamHeaders.Referer = 'https://www.youtube.com/';
      upstreamHeaders.Origin = 'https://www.youtube.com';
    }

    const upstream = await fetch(target.toString(), {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: upstreamHeaders,
      redirect: 'follow',
    });

    const contentType = upstream.headers.get('content-type') || 'audio/mp4';
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges') || 'bytes';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', acceptRanges);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (req.method === 'HEAD') {
      res.status(upstream.status).end();
      return;
    }

    res.status(upstream.status);

    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
      const writable = res as unknown as NodeJS.WritableStream;
      if (typeof writable.write === 'function') {
        nodeStream.on('error', () => {
          try {
            res.end();
          } catch {
            // ignore
          }
        });
        nodeStream.pipe(writable);
        return;
      }
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(502).send(
      JSON.stringify({
        error: 'Stream proxy upstream failed',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
