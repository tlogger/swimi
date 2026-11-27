const DEFAULT_SUPABASE_URL = 'https://johtqemdlprtbpohdkgu.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_Aj8gNxqXefjkBg6H6zsCxw_icac_-2G';

const ALLOWED_POOL_COLUMNS = [
  'id',
  'name',
  'short_name',
  'address',
  'address_detail',
  'city',
  'district',
  'phone',
  'homepage',
  'lat',
  'lng',
  'lane_length',
  'lane_count',
  'depth',
  'break_rule',
  'weekly_schedule',
  'holiday_schedule',
  'closed_days_description',
  'closed_rules',
  'schedule_text',
  'fee',
  'amenities',
  'parking_info',
  'etc_info',
  'updated_by',
  'is_deleted',
  'updated_at',
] as const;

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

function sanitizePoolRow(body: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const key of ALLOWED_POOL_COLUMNS) {
    if (key in body && body[key] !== undefined) {
      sanitized[key] = body[key];
    }
  }
  if (typeof sanitized.updated_by === 'string' && !UUID_REGEX.test(sanitized.updated_by)) {
    sanitized.updated_by = null;
  }
  sanitized.updated_at = new Date().toISOString();
  return sanitized;
}

function isForeignKeyUpdatedByError(status: number, errText: string): boolean {
  return status === 409 && errText.includes('23503') && errText.includes('updated_by');
}

export default async function handler(req: ApiReq, res: ApiRes) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).end();
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_KEY;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  const method = req.method || 'GET';

  if (method === 'GET') {
    const sinceRaw = req.query?.since;
    const since = typeof sinceRaw === 'string' && sinceRaw.trim() ? sinceRaw.trim() : null;
    const bustRaw = req.query?.bust;
    const bust = bustRaw === '1' || bustRaw === 'true';

    const params = new URLSearchParams({
      select: '*',
      order: since ? 'updated_at.asc' : 'name.asc',
      limit: '2000',
    });

    if (since) {
      params.set('updated_at', `gt.${since}`);
    } else {
      params.set('is_deleted', 'eq.false');
    }

    const targetUrl = `${supabaseUrl}/rest/v1/swimi_pools?${params.toString()}`;

    try {
      const upstream = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: `Supabase error ${upstream.status}`, detail: errText });
        return;
      }

      const data = await upstream.json();

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (bust) {
        res.setHeader('Cache-Control', 'no-store');
      } else if (since) {
        res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      } else {
        res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
      }

      res.status(200).json(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      res.status(502).json({ error: 'Upstream fetch failed', detail: message });
    }
    return;
  }

  if (method === 'POST' || method === 'PUT') {
    res.setHeader('Cache-Control', 'no-store');
    if (!supabaseServiceKey) {
      res.status(500).json({ error: 'Server write key is not configured (SUPABASE_SERVICE_ROLE_KEY)' });
      return;
    }

    const body = parseBody(req.body);
    if (!body || typeof body.id !== 'string' || !body.id.trim() || typeof body.name !== 'string' || !body.name.trim()) {
      res.status(400).json({ error: 'Invalid pool payload: id and name are required' });
      return;
    }

    const row = sanitizePoolRow(body);
    const targetUrl = `${supabaseUrl}/rest/v1/swimi_pools?on_conflict=id`;

    const doUpsert = (payload: Record<string, unknown>) =>
      fetch(targetUrl, {
        method: 'POST',
        headers: {
          apikey: supabaseServiceKey,
          Authorization: `Bearer ${supabaseServiceKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });

    try {
      let upstream = await doUpsert(row);
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        if (row.updated_by && isForeignKeyUpdatedByError(upstream.status, errText)) {
          upstream = await doUpsert({ ...row, updated_by: null });
        } else {
          res.status(upstream.status).json({ error: `Supabase write error ${upstream.status}`, detail: errText });
          return;
        }
      }

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: `Supabase write error ${upstream.status}`, detail: errText });
        return;
      }

      const rows = (await upstream.json()) as Record<string, unknown>[];
      const saved = Array.isArray(rows) ? rows[0] ?? null : rows;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.status(200).json(saved);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      res.status(502).json({ error: 'Upstream write failed', detail: message });
    }
    return;
  }

  if (method === 'DELETE' || method === 'PATCH') {
    res.setHeader('Cache-Control', 'no-store');
    if (!supabaseServiceKey) {
      res.status(500).json({ error: 'Server write key is not configured (SUPABASE_SERVICE_ROLE_KEY)' });
      return;
    }

    const body = parseBody(req.body);
    const queryIdRaw = req.query?.id;
    const queryId = typeof queryIdRaw === 'string' ? queryIdRaw.trim() : '';
    const bodyId = body && typeof body.id === 'string' ? body.id.trim() : '';
    const poolId = queryId || bodyId;

    if (!poolId) {
      res.status(400).json({ error: 'Pool id is required for delete' });
      return;
    }

    const rawUpdatedBy = body && typeof body.updated_by === 'string' ? body.updated_by : null;
    const updatedBy = rawUpdatedBy && UUID_REGEX.test(rawUpdatedBy) ? rawUpdatedBy : null;
    const targetUrl = `${supabaseUrl}/rest/v1/swimi_pools?id=eq.${encodeURIComponent(poolId)}`;

    const doPatch = (userId: string | null) =>
      fetch(targetUrl, {
        method: 'PATCH',
        headers: {
          apikey: supabaseServiceKey,
          Authorization: `Bearer ${supabaseServiceKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({
          is_deleted: true,
          updated_by: userId,
          updated_at: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(10000),
      });

    try {
      let upstream = await doPatch(updatedBy);
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        if (updatedBy && isForeignKeyUpdatedByError(upstream.status, errText)) {
          upstream = await doPatch(null);
        } else {
          res.status(upstream.status).json({ error: `Supabase delete error ${upstream.status}`, detail: errText });
          return;
        }
      }

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: `Supabase delete error ${upstream.status}`, detail: errText });
        return;
      }

      const rows = (await upstream.json()) as Record<string, unknown>[];
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.status(200).json({ ok: true, deleted: Array.isArray(rows) ? rows.length : 0 });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      res.status(502).json({ error: 'Upstream delete failed', detail: message });
    }
    return;
  }

  res.status(405).json({ error: 'Method Not Allowed' });
}
