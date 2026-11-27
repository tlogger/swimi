const DEFAULT_SUPABASE_URL = 'https://johtqemdlprtbpohdkgu.supabase.co';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ApiReq = {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).end();
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!supabaseServiceKey) {
    res.status(500).json({ error: 'Server key is not configured (SUPABASE_SERVICE_ROLE_KEY)' });
    return;
  }

  const method = req.method || 'GET';

  if (method === 'GET') {
    const userIdRaw = req.query?.userId;
    const userId = typeof userIdRaw === 'string' ? userIdRaw.trim() : '';
    if (!UUID_REGEX.test(userId)) {
      res.status(400).json({ error: 'Valid userId (UUID) is required' });
      return;
    }

    const targetUrl = `${supabaseUrl}/rest/v1/swimi_user_interactions?user_id=eq.${encodeURIComponent(userId)}&select=*`;

    try {
      const upstream = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          apikey: supabaseServiceKey,
          Authorization: `Bearer ${supabaseServiceKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: `Supabase interactions load error ${upstream.status}`, detail: errText });
        return;
      }

      const data = await upstream.json();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.status(200).json(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      res.status(502).json({ error: 'Upstream interactions load failed', detail: message });
    }
    return;
  }

  if (method === 'POST') {
    const body = parseBody(req.body);
    const userId = body && typeof body.user_id === 'string' ? body.user_id.trim() : '';
    const poolId = body && typeof body.pool_id === 'string' ? body.pool_id.trim() : '';

    if (!UUID_REGEX.test(userId) || !poolId) {
      res.status(400).json({ error: 'Invalid interaction payload: valid user_id (UUID) and pool_id are required' });
      return;
    }

    const row = {
      user_id: userId,
      pool_id: poolId,
      is_favorite: Boolean(body?.is_favorite),
      is_visited: Boolean(body?.is_visited),
      visited_at: typeof body?.visited_at === 'string' ? body.visited_at : null,
      visit_count: typeof body?.visit_count === 'number' && Number.isFinite(body.visit_count) ? body.visit_count : 0,
      memo: typeof body?.memo === 'string' ? body.memo : null,
      updated_at: new Date().toISOString(),
    };

    const targetUrl = `${supabaseUrl}/rest/v1/swimi_user_interactions?on_conflict=user_id,pool_id`;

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
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(10000),
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: `Supabase interaction save error ${upstream.status}`, detail: errText });
        return;
      }

      const rows = (await upstream.json()) as Record<string, unknown>[];
      const saved = Array.isArray(rows) ? rows[0] ?? null : rows;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.status(200).json(saved);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      res.status(502).json({ error: 'Upstream interaction save failed', detail: message });
    }
    return;
  }

  res.status(405).json({ error: 'Method Not Allowed' });
}
