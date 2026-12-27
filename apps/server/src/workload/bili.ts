import { createHash } from 'node:crypto';

const bvDurationCache = new Map<string, number>();
const dynPicCountCache = new Map<string, number>();

const BILI_MAX_ATTEMPTS = 3;
const BILI_RETRY_BASE_MS = 400;
const IDENTITY_TTL_MS = 24 * 60 * 60 * 1000;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

const DEFAULT_BILI_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_USER_AGENT,
  Referer: 'https://www.bilibili.com/',
  Origin: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

// 与 B 站 WBI 规范（及 biliboard-dev bili_api.rs）保持一致的 64 字节重排表
const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
  14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54,
  21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

interface BuvidPair {
  buvid3: string;
  buvid4: string;
  fetchedAt: number;
}

interface WbiKeyEntry {
  mixinKey: string;
  fetchedAt: number;
}

let buvidCache: BuvidPair | null = null;
let buvidInFlight: Promise<BuvidPair | null> | null = null;
let wbiCache: WbiKeyEntry | null = null;
let wbiInFlight: Promise<string | null> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clearBiliCache(): void {
  bvDurationCache.clear();
  dynPicCountCache.clear();
  buvidCache = null;
  buvidInFlight = null;
  wbiCache = null;
  wbiInFlight = null;
}

function dropBiliIdentityCache(): void {
  buvidCache = null;
  wbiCache = null;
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

export function buildWbiMixinKey(imgKey: string, subKey: string): string {
  const raw = `${imgKey}${subKey}`;
  let out = '';
  for (const idx of MIXIN_KEY_ENC_TAB) {
    if (idx < raw.length) {
      out += raw[idx];
      if (out.length === 32) break;
    }
  }
  return out;
}

function extractUrlKeyStem(url: string): string {
  const clean = url.split('?')[0] ?? '';
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * 按 B 站 WBI 规则生成带 wts + web_location + w_rid 的查询串。
 */
export function signWbiParams(
  params: Record<string, string>,
  mixinKey: string,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const all: Array<[string, string]> = Object.entries({
    ...params,
    web_location: '1550101',
    wts: String(nowSec),
  }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const query = all
    .map(([k, v]) => {
      const cleaned = v.replace(/[!'()*]/g, '');
      return `${encodeURIComponent(k)}=${encodeURIComponent(cleaned)}`;
    })
    .join('&');

  const wRid = createHash('md5').update(`${query}${mixinKey}`).digest('hex');
  return `${query}&w_rid=${wRid}`;
}

async function getBuvidCookie(): Promise<string | null> {
  const envCookie = process.env.BILI_COOKIE?.trim();
  if (envCookie) return envCookie;

  const now = Date.now();
  if (buvidCache && now - buvidCache.fetchedAt < IDENTITY_TTL_MS) {
    return `buvid3=${buvidCache.buvid3}; buvid4=${buvidCache.buvid4}; opus-goback=1`;
  }

  if (!buvidInFlight) {
    buvidInFlight = (async () => {
      try {
        const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
          headers: DEFAULT_BILI_HEADERS,
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) return null;
        const json = (await res.json()) as {
          code?: number;
          data?: { b_3?: string; b_4?: string };
        };
        const b3 = json.data?.b_3?.trim();
        const b4 = json.data?.b_4?.trim();
        if (json.code === 0 && b3 && b4) {
          buvidCache = { buvid3: b3, buvid4: b4, fetchedAt: Date.now() };
          return buvidCache;
        }
        return null;
      } catch {
        return null;
      } finally {
        buvidInFlight = null;
      }
    })();
  }

  const pair = await buvidInFlight;
  return pair ? `buvid3=${pair.buvid3}; buvid4=${pair.buvid4}; opus-goback=1` : null;
}

async function getWbiMixinKey(cookie: string | null): Promise<string | null> {
  const now = Date.now();
  if (wbiCache && now - wbiCache.fetchedAt < IDENTITY_TTL_MS) {
    return wbiCache.mixinKey;
  }

  if (!wbiInFlight) {
    wbiInFlight = (async () => {
      try {
        const headers: Record<string, string> = { ...DEFAULT_BILI_HEADERS };
        if (cookie) headers.Cookie = cookie;
        const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
          headers,
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) return null;
        const json = (await res.json()) as {
          data?: { wbi_img?: { img_url?: string; sub_url?: string } };
        };
        const imgUrl = json.data?.wbi_img?.img_url?.trim();
        const subUrl = json.data?.wbi_img?.sub_url?.trim();
        if (!imgUrl || !subUrl) return null;
        const mixinKey = buildWbiMixinKey(extractUrlKeyStem(imgUrl), extractUrlKeyStem(subUrl));
        if (mixinKey.length === 32) {
          wbiCache = { mixinKey, fetchedAt: Date.now() };
          return mixinKey;
        }
        return null;
      } catch {
        return null;
      } finally {
        wbiInFlight = null;
      }
    })();
  }

  return wbiInFlight;
}

async function fetchBiliJsonWithRetry<T extends { code?: number }>(
  buildRequest: (cookie: string | null) => Promise<string> | string,
  retryBaseMs = BILI_RETRY_BASE_MS,
): Promise<T | null> {
  for (let attempt = 0; attempt < BILI_MAX_ATTEMPTS; attempt++) {
    let rateLimited = false;
    try {
      const cookie = await getBuvidCookie();
      const url = await buildRequest(cookie);
      const headers: Record<string, string> = { ...DEFAULT_BILI_HEADERS };
      if (cookie) headers.Cookie = cookie;

      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(6_000),
      });
      if (res.status === 412 || res.status === 429) {
        rateLimited = true;
        dropBiliIdentityCache();
      } else if (res.ok) {
        const json = (await res.json()) as T;
        if (json?.code === -352 || json?.code === -412) {
          rateLimited = true;
          dropBiliIdentityCache();
        } else {
          return json;
        }
      }
    } catch {
      // 网络异常或超时，进入重试
    }
    if (attempt < BILI_MAX_ATTEMPTS - 1) {
      const factor = rateLimited ? 3 : 1;
      await sleep(retryBaseMs * factor * 2 ** attempt);
    }
  }
  return null;
}

/**
 * 通过 B 站公开视频详情接口查询视频精确时长（秒）。
 * 参考 biliboard-dev：使用标准浏览器头 + buvid3/buvid4 SPI 预热 + WBI 签名，
 * 遇到 HTTP 412/异常时主动刷新身份并退避重试，绝不缓存失败结果。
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
    async (cookie) => {
      const mixinKey = await getWbiMixinKey(cookie);
      if (mixinKey) {
        const query = signWbiParams({ bvid }, mixinKey);
        return `https://api.bilibili.com/x/web-interface/view?${query}`;
      }
      return `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`;
    },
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
    () =>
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
