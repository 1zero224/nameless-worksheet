const bvDurationCache = new Map<string, number | null>();
const dynPicCountCache = new Map<string, number | null>();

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

/**
 * 通过 B 站公开视频详情接口查询视频精确时长（秒）。失败或超时返回 null，绝不阻塞主流程。
 */
export async function fetchBiliVideoDurationSec(bvid: string): Promise<number | null> {
  if (bvDurationCache.has(bvid)) {
    return bvDurationCache.get(bvid) ?? null;
  }
  try {
    const res = await fetch(
      `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 nameless-worksheet/1.0' },
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!res.ok) {
      bvDurationCache.set(bvid, null);
      return null;
    }
    const data = (await res.json()) as { code?: number; data?: { duration?: number } };
    const dur =
      data.code === 0 && typeof data.data?.duration === 'number' ? data.data.duration : null;
    bvDurationCache.set(bvid, dur);
    return dur;
  } catch {
    return null;
  }
}

/**
 * 通过 B 站公开动态详情接口查询图文动态图片张数。失败或超时返回 null。
 */
export async function fetchBiliDynamicPicCount(dynId: string): Promise<number | null> {
  if (dynPicCountCache.has(dynId)) {
    return dynPicCountCache.get(dynId) ?? null;
  }
  try {
    const res = await fetch(
      `https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?id=${encodeURIComponent(dynId)}`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 nameless-worksheet/1.0' },
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!res.ok) {
      dynPicCountCache.set(dynId, null);
      return null;
    }
    const data = (await res.json()) as {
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
    };
    const major = data.code === 0 ? data.data?.item?.modules?.module_dynamic?.major : undefined;
    const count = major?.draw?.items?.length ?? major?.opus?.pics?.length ?? null;
    dynPicCountCache.set(dynId, count);
    return count;
  } catch {
    return null;
  }
}
