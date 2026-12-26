const bvDurationCache = new Map<string, number>();
const dynPicCountCache = new Map<string, number>();

const BILI_MAX_ATTEMPTS = 3;
const BILI_RETRY_BASE_MS = 300;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clearBiliCache(): void {
  bvDurationCache.clear();
  dynPicCountCache.clear();
}

export function extractBvid(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : null;
}

export function extractBiliDynamicId(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/(?:t\.bilibili\.com|bilibili\.com\/opus)\/(\d{10,})/);
  return m?.[1] ?? null;
}

async function fetchBiliJsonWithRetry<T>(
  url: string,
  retryBaseMs = BILI_RETRY_BASE_MS,
): Promise<T | null> {
  for (let attempt = 0; attempt < BILI_MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 nameless-worksheet/1.0' },
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        return (await res.json()) as T;
      }
    } catch {
      // 网络异常或超时，进入重试
    }
    if (attempt < BILI_MAX_ATTEMPTS - 1) {
      await sleep(retryBaseMs * 2 ** attempt);
    }
  }
  return null;
}

/**
 * 通过 B 站公开视频详情接口查询视频精确时长（秒）。
 * 遇到 HTTP 错误（如 412）或异常时绝不写入缓存，仅在 code === 0 且拿到有效正数时缓存。
 */
export async function fetchBiliVideoDurationSec(
  bvid: string,
  opts?: { retryBaseMs?: number },
): Promise<number | null> {
  const cached = bvDurationCache.get(bvid);
  if (cached !== undefined) {
    return cached;
  }
  const data = await fetchBiliJsonWithRetry<{ code?: number; data?: { duration?: number } }>(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    opts?.retryBaseMs,
  );
  if (data?.code !== 0) {
    return null;
  }
  const dur =
    typeof data.data?.duration === 'number' &&
    Number.isFinite(data.data.duration) &&
    data.data.duration > 0
      ? data.data.duration
      : null;
  if (dur !== null) {
    bvDurationCache.set(bvid, dur);
  }
  return dur;
}

/**
 * 通过 B 站公开动态详情接口查询图文动态图片张数。
 * 遇到 HTTP 错误或异常时绝不写入缓存，仅在 code === 0 且拿到有效正数时缓存。
 */
export async function fetchBiliDynamicPicCount(
  dynId: string,
  opts?: { retryBaseMs?: number },
): Promise<number | null> {
  const cached = dynPicCountCache.get(dynId);
  if (cached !== undefined) {
    return cached;
  }
  const data = await fetchBiliJsonWithRetry<{
    code?: number;
    data?: {
      item?: {
        modules?: {
          module_dynamic?: {
            major?: {
              draw?: { items?: unknown[] };
              opus?: { pics?: unknown[] };
            };
          };
        };
      };
    };
  }>(
    `https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?id=${encodeURIComponent(dynId)}`,
    opts?.retryBaseMs,
  );
  if (data?.code !== 0) {
    return null;
  }
  const major = data.data?.item?.modules?.module_dynamic?.major;
  const rawCount = major?.draw?.items?.length ?? major?.opus?.pics?.length ?? null;
  const count =
    typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0 ? rawCount : null;
  if (count !== null) {
    dynPicCountCache.set(dynId, count);
  }
  return count;
}
