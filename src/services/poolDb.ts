import { SwimmingPool } from '../types/pool';
import { UserInteractionState, UserInteractionsMap } from '../types/auth';
import { getSupabase } from './supabaseClient';
import { isDepthOver18m } from '../utils/scheduleCalculator';

/** Supabase row -> SwimmingPool 도메인 모델 매핑 */
function mapRowToSwimmingPool(row: any): SwimmingPool {
  const isOver18 = Boolean(
    row.over18m ||
    row.amenities?.over18m ||
    (row.depth && isDepthOver18m(row.depth))
  );

  return {
    id: row.id,
    name: row.name,
    shortName: row.short_name || undefined,
    address: row.address,
    addressDetail: row.address_detail || undefined,
    city: row.city,
    district: row.district || undefined,
    phone: row.phone || undefined,
    homepage: row.homepage || undefined,
    lat: Number(row.lat),
    lng: Number(row.lng),
    laneLength: row.lane_length as 25 | 50,
    laneCount: row.lane_count ? Number(row.lane_count) : undefined,
    depth: row.depth || undefined,
    over18m: isOver18,
    breakRule: row.break_rule || undefined,
    breakTime: row.break_time || row.schedule_text?.breakTime || undefined,
    weeklySchedule: row.weekly_schedule || {},
    holidaySchedule: row.holiday_schedule || { isOpen: false, sessions: [], hourlySlots: [] },
    closedDaysDescription: row.closed_days_description || undefined,
    closedRules: row.closed_rules || [],
    temporaryClosure: row.schedule_text?.temporaryClosure || undefined,
    scheduleText: row.schedule_text || {},
    fee: row.fee || { standard: { adult: 0 } },
    amenities: {
      dehydrator: Boolean(row.amenities?.dehydrator),
      dryer: Boolean(row.amenities?.dryer),
      soap: Boolean(row.amenities?.soap),
      walkingLane: Boolean(row.amenities?.walkingLane),
      kickboard: Boolean(row.amenities?.kickboard),
      flippers: Boolean(row.amenities?.flippers),
      parking: Boolean(row.amenities?.parking),
      swimShop: Boolean(row.amenities?.swimShop),
      cafe: Boolean(row.amenities?.cafe),
      warmRoom: Boolean(row.amenities?.warmRoom),
      over18m: isOver18,
    },
    parkingInfo: row.parking_info || undefined,
    etcInfo: row.etc_info || undefined,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    is_deleted: row.is_deleted,
  };
}

const isValidUuid = (id?: string): boolean =>
  Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));

/** SwimmingPool 도메인 모델 -> Supabase upsert 레코드 매핑 */
function mapPoolToDbRow(pool: SwimmingPool, userId?: string): Record<string, any> {
  return {
    id: pool.id,
    name: pool.name,
    short_name: pool.shortName || null,
    address: pool.address,
    address_detail: pool.addressDetail || null,
    city: pool.city,
    district: pool.district || null,
    phone: pool.phone || null,
    homepage: pool.homepage || null,
    lat: pool.lat,
    lng: pool.lng,
    lane_length: pool.laneLength,
    lane_count: pool.laneCount || null,
    depth: pool.depth || null,
    break_rule: pool.breakRule || null,
    weekly_schedule: pool.weeklySchedule || {},
    holiday_schedule: pool.holidaySchedule || {},
    closed_days_description: pool.closedDaysDescription || null,
    closed_rules: pool.closedRules || [],
    schedule_text: {
      ...(pool.scheduleText || {}),
      temporaryClosure: pool.temporaryClosure || null,
      breakTime: pool.breakTime || pool.scheduleText?.breakTime || null,
    },
    fee: pool.fee || {},
    amenities: {
      ...(pool.amenities || {}),
      over18m: Boolean(
        pool.over18m !== undefined
          ? pool.over18m
          : (pool.amenities?.over18m !== undefined
              ? pool.amenities.over18m
              : (pool.depth && isDepthOver18m(pool.depth)))
      ),
    },
    parking_info: pool.parkingInfo || null,
    etc_info: pool.etcInfo || null,
    updated_by: isValidUuid(userId) ? userId : null,
    is_deleted: pool.is_deleted ?? false,
    updated_at: new Date().toISOString(),
  };
}

const SWIMI_POOLS_CACHE_KEY = 'swimi_pools_cache_v1';
const SWIMI_POOLS_CACHE_TS_KEY = 'swimi_pools_cache_ts_v1';
const SWIMI_POOLS_CURSOR_KEY = 'swimi_pools_cursor_v1';
const SWIMI_CACHE_TTL_MS = 30 * 60 * 1000; // 30분 로컬 캐시

function readCachedPools(): { pools: SwimmingPool[]; cachedAt: number; cursor: string | null } | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(SWIMI_POOLS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SwimmingPool[];
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const cachedAt = Number(window.localStorage.getItem(SWIMI_POOLS_CACHE_TS_KEY) || '0');
    const cursor = window.localStorage.getItem(SWIMI_POOLS_CURSOR_KEY);
    return { pools: parsed, cachedAt, cursor };
  } catch {
    return null;
  }
}

function writeCachedPools(pools: SwimmingPool[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    let maxUpdatedAt = '';
    for (const p of pools) {
      if (p.updatedAt && p.updatedAt > maxUpdatedAt) {
        maxUpdatedAt = p.updatedAt;
      }
    }
    window.localStorage.setItem(SWIMI_POOLS_CACHE_KEY, JSON.stringify(pools));
    window.localStorage.setItem(SWIMI_POOLS_CACHE_TS_KEY, String(Date.now()));
    if (maxUpdatedAt) {
      window.localStorage.setItem(SWIMI_POOLS_CURSOR_KEY, maxUpdatedAt);
    }
  } catch {
    // localStorage 용량 초과 시 무시
  }
}

function upsertCachedPool(pool: SwimmingPool): void {
  const cached = readCachedPools();
  if (!cached) return;
  const idx = cached.pools.findIndex((p) => p.id === pool.id);
  const next = idx >= 0
    ? cached.pools.map((p, i) => (i === idx ? pool : p))
    : [...cached.pools, pool].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  writeCachedPools(next);
}

function removeCachedPool(poolId: string): void {
  const cached = readCachedPools();
  if (!cached) return;
  writeCachedPools(cached.pools.filter((p) => p.id !== poolId));
}

/**
 * 1. 수영장 데이터 로드 (L1 localStorage 캐시 -> Vercel Edge CDN /api/pools -> Supabase 폴백)
 * - 재방문(30분 이내) 시 네트워크 요청 0회
 * - 30분 경과 시 updated_at 델타 동기화 또는 Vercel Edge CDN(s-maxage=3600) 경유로 Supabase Egress 최소화
 */
export async function loadAllPoolsFromDb(forceRefresh = false): Promise<SwimmingPool[]> {
  const cached = readCachedPools();
  const now = Date.now();

  if (!forceRefresh && cached && now - cached.cachedAt < SWIMI_CACHE_TTL_MS) {
    return cached.pools;
  }

  // 델타 동기화 시도 (로컬 캐시 + 커서가 있는 경우)
  if (!forceRefresh && cached && cached.cursor) {
    try {
      const deltaRes = await fetch(`/api/pools?since=${encodeURIComponent(cached.cursor)}`);
      if (deltaRes.ok) {
        const deltaRows = (await deltaRes.json()) as Record<string, any>[];
        if (Array.isArray(deltaRows)) {
          if (deltaRows.length === 0) {
            window.localStorage.setItem(SWIMI_POOLS_CACHE_TS_KEY, String(now));
            return cached.pools;
          }
          const byId = new Map<string, SwimmingPool>(cached.pools.map((p) => [p.id, p]));
          let maxUpdated = cached.cursor;
          for (const row of deltaRows) {
            if (row.updated_at && row.updated_at > maxUpdated) {
              maxUpdated = row.updated_at;
            }
            if (row.is_deleted) {
              byId.delete(row.id);
            } else {
              byId.set(row.id, mapRowToSwimmingPool(row));
            }
          }
          const merged = Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
          writeCachedPools(merged);
          if (maxUpdated) {
            window.localStorage.setItem(SWIMI_POOLS_CURSOR_KEY, maxUpdated);
          }
          return merged;
        }
      }
    } catch {
      // Edge 델타 실패 시 전체 캐시 API로 폴백
    }
  }

  // Vercel Edge CDN 프록시(/api/pools) 우선 조회
  try {
    const apiUrl = forceRefresh ? '/api/pools?bust=1' : '/api/pools';
    const res = await fetch(apiUrl);
    if (res.ok) {
      const rows = (await res.json()) as Record<string, any>[];
      if (Array.isArray(rows) && rows.length > 0) {
        const mapped = rows.map(mapRowToSwimmingPool);
        writeCachedPools(mapped);
        return mapped;
      }
    }
  } catch {
    // 로컬 vite dev 등 /api/pools 미지원 환경에서는 Supabase 직접 조회로 폴백
  }

  const client = getSupabase();
  const { data, error } = await client
    .from('swimi_pools')
    .select('*')
    .eq('is_deleted', false)
    .order('name', { ascending: true })
    .limit(2000);

  if (error) {
    console.error('Supabase swimi_pools 로드 실패:', error.message);
    if (cached) return cached.pools;
    throw error;
  }

  if (!data || data.length === 0) {
    console.warn('Supabase swimi_pools에 수영장 데이터가 없습니다.');
    return [];
  }

  const mapped = data.map(mapRowToSwimmingPool);
  writeCachedPools(mapped);
  return mapped;
}

// 하위 호환 별칭
export const loadAllPoolsWithDbSync = loadAllPoolsFromDb;

/**
 * 2. 수영장 정보 수정 내용 중앙 클라우드 DB(Supabase/PostgREST)에 저장
 * - 프로덕션: Vercel Serverless API(/api/pools POST) 경유 (service_role)
 * - 로컬 vite dev 등 /api/pools 미지원 시 직접 Supabase 호출 폴백
 */
export async function savePoolToDb(
  pool: SwimmingPool,
  userId?: string
): Promise<SwimmingPool> {
  const updatedPool: SwimmingPool = {
    ...pool,
    updatedAt: new Date().toISOString(),
    updatedBy: userId,
  };

  const row = mapPoolToDbRow(updatedPool, userId);

  // 1) Vercel Serverless API 프록시 우선 호출
  if (typeof window !== 'undefined') {
    let shouldFallback = false;
    try {
      const res = await fetch('/api/pools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(row),
      });
      if (res.ok) {
        const data = await res.json();
        const saved = data ? mapRowToSwimmingPool(data) : updatedPool;
        upsertCachedPool(saved);
        return saved;
      }
      if (res.status === 404 || res.status === 405) {
        shouldFallback = true;
      } else {
        const errBody = await res.text().catch(() => '');
        throw new Error(`수영장 저장 API 오류 (${res.status}): ${errBody}`);
      }
    } catch (err) {
      if (!shouldFallback) {
        // 네트워크 단절 또는 API가 명시적 오류를 반환한 경우 로컬 vite dev 외에는 그대로 에러 전파
        if (!(err instanceof TypeError)) {
          console.error('API /api/pools 저장 실패:', err);
          throw err;
        }
        shouldFallback = true;
      }
    }

    if (!shouldFallback) {
      throw new Error('수영장 저장에 실패했습니다.');
    }
  }

  // 2) 로컬 개발 환경 폴백: Supabase 직접 upsert
  const client = getSupabase();
  let { data, error } = await client
    .from('swimi_pools')
    .upsert(row, { onConflict: 'id' })
    .select()
    .single();

  if (error && error.code === '23503' && row.updated_by) {
    const retry = await client
      .from('swimi_pools')
      .upsert({ ...row, updated_by: null }, { onConflict: 'id' })
      .select()
      .single();
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    console.error('Supabase swimi_pools 저장 실패:', error.message);
    throw error;
  }

  const saved = data ? mapRowToSwimmingPool(data) : updatedPool;
  upsertCachedPool(saved);
  return saved;
}

/**
 * 2-1. 수영장 클라우드 DB 삭제 처리 (소프트 딜리트 is_deleted: true)
 * - 프로덕션: Vercel Serverless API(/api/pools DELETE) 경유 (service_role)
 * - 로컬 vite dev 등 /api/pools 미지원 시 직접 Supabase 호출 폴백
 */
export async function deletePoolFromDb(poolId: string, userId?: string): Promise<boolean> {
  const validUserId = isValidUuid(userId) ? userId : null;

  // 1) Vercel Serverless API 프록시 우선 호출
  if (typeof window !== 'undefined') {
    let shouldFallback = false;
    try {
      const res = await fetch(`/api/pools?id=${encodeURIComponent(poolId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: poolId, updated_by: validUserId }),
      });
      if (res.ok) {
        removeCachedPool(poolId);
        return true;
      }
      if (res.status === 404 || res.status === 405) {
        shouldFallback = true;
      } else {
        const errBody = await res.text().catch(() => '');
        throw new Error(`수영장 삭제 API 오류 (${res.status}): ${errBody}`);
      }
    } catch (err) {
      if (!shouldFallback) {
        if (!(err instanceof TypeError)) {
          console.error('API /api/pools 삭제 실패:', err);
          throw err;
        }
        shouldFallback = true;
      }
    }

    if (!shouldFallback) {
      throw new Error('수영장 삭제에 실패했습니다.');
    }
  }

  // 2) 로컬 개발 환경 폴백: Supabase 직접 update
  const client = getSupabase();
  let { error } = await client
    .from('swimi_pools')
    .update({
      is_deleted: true,
      updated_by: validUserId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', poolId);

  if (error && error.code === '23503' && validUserId) {
    const retry = await client
      .from('swimi_pools')
      .update({
        is_deleted: true,
        updated_by: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', poolId);
    error = retry.error;
  }

  if (error) {
    console.error('Supabase swimi_pools 삭제(is_deleted) 실패:', error.message);
    throw error;
  }

  removeCachedPool(poolId);
  return true;
}

function mapInteractionRows(rows: Record<string, any>[]): UserInteractionsMap {
  const interactionsMap: UserInteractionsMap = {};
  rows.forEach((row) => {
    interactionsMap[row.pool_id] = {
      isFavorite: Boolean(row.is_favorite),
      isVisited: Boolean(row.is_visited),
      visitedAt: row.visited_at,
      visitCount: row.visit_count || (row.is_visited ? 1 : 0),
      memo: row.memo || null,
    };
  });
  return interactionsMap;
}

async function upsertInteractionRow(row: {
  user_id: string;
  pool_id: string;
  is_favorite: boolean;
  is_visited: boolean;
  visited_at: string | null;
  visit_count: number;
  memo: string | null;
  updated_at: string;
}): Promise<void> {
  // 1) Vercel Serverless API 프록시 우선 호출
  if (typeof window !== 'undefined') {
    let shouldFallback = false;
    try {
      const res = await fetch('/api/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(row),
      });
      if (res.ok) {
        return;
      }
      if (res.status === 404 || res.status === 405) {
        shouldFallback = true;
      } else {
        const errBody = await res.text().catch(() => '');
        throw new Error(`상호작용 저장 API 오류 (${res.status}): ${errBody}`);
      }
    } catch (err) {
      if (!shouldFallback) {
        if (!(err instanceof TypeError)) {
          console.error('API /api/interactions 저장 실패:', err);
          throw err;
        }
        shouldFallback = true;
      }
    }
    if (!shouldFallback) {
      throw new Error('상호작용 저장에 실패했습니다.');
    }
  }

  // 2) 로컬 개발 환경 폴백: Supabase 직접 upsert
  const client = getSupabase();
  const { error } = await client
    .from('swimi_user_interactions')
    .upsert(row, { onConflict: 'user_id,pool_id' });

  if (error) {
    console.error('Supabase 상호작용 저장 실패:', error.message);
    throw error;
  }
}

/**
 * 3. 사용자별 전체 도장깨기(체크인) & 즐겨찾기 상태 클라우드 DB에서 로드
 */
export async function loadUserInteractions(userId: string): Promise<UserInteractionsMap> {
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch(`/api/interactions?userId=${encodeURIComponent(userId)}`);
      if (res.ok) {
        const rows = (await res.json()) as Record<string, any>[];
        return mapInteractionRows(Array.isArray(rows) ? rows : []);
      }
      if (res.status !== 404 && res.status !== 405) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`상호작용 로드 API 오류 (${res.status}): ${errBody}`);
      }
    } catch (err) {
      if (!(err instanceof TypeError)) {
        console.error('API /api/interactions 로드 실패:', err);
        throw err;
      }
    }
  }

  const client = getSupabase();
  const { data, error } = await client
    .from('swimi_user_interactions')
    .select('*')
    .eq('user_id', userId);

  if (error) {
    console.error('Supabase swimi_user_interactions 로드 실패:', error.message);
    throw error;
  }

  return mapInteractionRows(data || []);
}

/**
 * 4. 즐겨찾기 (내가 가고 싶은 곳) 토글 (클라우드 DB에 저장)
 */
export async function toggleFavoriteInDb(
  userId: string,
  poolId: string,
  currentInteractions: UserInteractionsMap
): Promise<UserInteractionsMap> {
  const current = currentInteractions[poolId] || {
    isFavorite: false,
    isVisited: false,
    visitCount: 0,
    visitedAt: null,
    memo: null,
  };

  const nextFavorite = !current.isFavorite;
  const updatedState: UserInteractionState = {
    ...current,
    isFavorite: nextFavorite,
  };

  const newMap: UserInteractionsMap = {
    ...currentInteractions,
    [poolId]: updatedState,
  };

  await upsertInteractionRow({
    user_id: userId,
    pool_id: poolId,
    is_favorite: nextFavorite,
    is_visited: updatedState.isVisited,
    visited_at: updatedState.visitedAt ?? null,
    visit_count: updatedState.visitCount,
    memo: updatedState.memo ?? null,
    updated_at: new Date().toISOString(),
  });

  return newMap;
}

/**
 * 5. 체크인 / 도장깨기 (내가 방문한 적이 있음) 토글 (클라우드 DB에 저장)
 */
export async function toggleCheckInInDb(
  userId: string,
  poolId: string,
  currentInteractions: UserInteractionsMap,
  customMemo?: string
): Promise<UserInteractionsMap> {
  const current = currentInteractions[poolId] || {
    isFavorite: false,
    isVisited: false,
    visitCount: 0,
    visitedAt: null,
    memo: null,
  };

  const now = new Date().toISOString();
  const nextVisited = !current.isVisited;
  const nextCount = nextVisited ? (current.visitCount || 0) + 1 : current.visitCount;
  const nextVisitedAt = nextVisited ? (current.visitedAt || now) : current.visitedAt;

  const updatedState: UserInteractionState = {
    ...current,
    isVisited: nextVisited,
    visitCount: nextCount,
    visitedAt: nextVisitedAt,
    memo: customMemo !== undefined ? customMemo : current.memo,
  };

  const newMap: UserInteractionsMap = {
    ...currentInteractions,
    [poolId]: updatedState,
  };

  await upsertInteractionRow({
    user_id: userId,
    pool_id: poolId,
    is_favorite: updatedState.isFavorite,
    is_visited: nextVisited,
    visited_at: nextVisitedAt ?? null,
    visit_count: nextCount,
    memo: updatedState.memo ?? null,
    updated_at: now,
  });

  return newMap;
}
