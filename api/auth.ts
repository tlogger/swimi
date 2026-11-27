const DEFAULT_SUPABASE_URL = 'https://johtqemdlprtbpohdkgu.supabase.co';

type ApiReq = {
  method?: string;
  body?: unknown;
};

type ApiRes = {
  setHeader: (name: string, value: string) => void;
  status: (code: number) => {
    json: (body: unknown) => void;
    send: (body: string) => void;
    end: () => void;
  };
};

const VALID_PROVIDERS = new Set(['google', 'kakao', 'naver', 'guest']);

function parseBody(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  return null;
}

export default async function handler(req: ApiReq, res: ApiRes) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!supabaseServiceKey) {
    res.status(500).json({ error: 'Server write key is not configured (SUPABASE_SERVICE_ROLE_KEY)' });
    return;
  }

  const body = parseBody(req.body);
  const provider = body && typeof body.provider === 'string' ? body.provider.trim() : '';
  const providerUserId = body && typeof body.provider_user_id === 'string' ? body.provider_user_id.trim() : '';

  if (!VALID_PROVIDERS.has(provider) || !providerUserId) {
    res.status(400).json({ error: 'Invalid auth payload: valid provider and provider_user_id are required' });
    return;
  }

  const dbRecord = {
    provider,
    provider_user_id: providerUserId,
    email: typeof body?.email === 'string' && body.email.trim() ? body.email.trim() : null,
    name: typeof body?.name === 'string' && body.name.trim() ? body.name.trim() : '수영인',
    profile_image: typeof body?.profile_image === 'string' && body.profile_image.trim() ? body.profile_image.trim() : null,
    access_token: typeof body?.access_token === 'string' && body.access_token.trim() ? body.access_token.trim() : null,
    last_login_at: new Date().toISOString(),
  };

  const targetUrl = `${supabaseUrl}/rest/v1/user_accounts?on_conflict=provider,provider_user_id`;

  try {
    const upstream = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        apikey: supabaseServiceKey,
        Authorization: `Bearer ${supabaseServiceKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Prefer: 'resolution=merge-duplicates,return=representation',
      },
      body: JSON.stringify(dbRecord),
      signal: AbortSignal.timeout(10000),
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      res.status(upstream.status).json({ error: `Supabase auth sync error ${upstream.status}`, detail: errText });
      return;
    }

    const rows = (await upstream.json()) as Record<string, unknown>[];
    const saved = Array.isArray(rows) ? rows[0] ?? null : rows;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).json(saved);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    res.status(502).json({ error: 'Upstream auth sync failed', detail: message });
  }
}
