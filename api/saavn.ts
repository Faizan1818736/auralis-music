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

const SAAVN_ENDPOINT = 'https://www.jiosaavn.com/api.php';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=300');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    const targetUrl = new URL(SAAVN_ENDPOINT);

    if (req.query) {
      for (const [key, value] of Object.entries(req.query)) {
        if (Array.isArray(value)) {
          value.forEach((v) => targetUrl.searchParams.append(key, v));
        } else if (typeof value === 'string') {
          targetUrl.searchParams.set(key, value);
        }
      }
    } else if (req.url) {
      const incoming = new URL(req.url, 'https://auralis.local');
      incoming.searchParams.forEach((v, k) => targetUrl.searchParams.set(k, v));
    }

    if (!targetUrl.searchParams.has('_format')) {
      targetUrl.searchParams.set('_format', 'json');
    }
    if (!targetUrl.searchParams.has('_marker')) {
      targetUrl.searchParams.set('_marker', '0');
    }

    const upstream = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://www.jiosaavn.com/',
        Origin: 'https://www.jiosaavn.com',
        Cookie: 'L=english%2Chindi; gdpr_acceptance=true; DL=english',
      },
    });

    const body = await upstream.text();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(upstream.status).send(body);
  } catch (err) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(502).send(
      JSON.stringify({
        error: 'Failed to reach JioSaavn upstream',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
