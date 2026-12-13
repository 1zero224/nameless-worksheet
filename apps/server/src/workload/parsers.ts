import type { WorkloadCategory } from '@nw/shared';
import { unzipSync } from 'fflate';

export type StandardWorkloadStage =
  | 'timing'
  | 'trans'
  | 'proof'
  | 'post'
  | 'typeset'
  | 'weekly_part';

const ARCHIVE_FREE_WORKSHEETS = new Set([
  '动漫工作表（留念用）',
  '视频（留念用）',
  '刺刺广播（留念用）',
  'WEB广播（留念用）',
  'GBC广播（留念用）',
]);

const EXACT_WORKSHEET_CATEGORIES: Record<string, WorkloadCategory> = {
  长视频全熟: 'av',
  中短视频: 'av',
  切片熟肉: 'av',
  '刺刺广播2025-2026': 'av',
  广播剧: 'av',
  总集篇: 'av',
  BD评论音轨: 'av',
  '动漫工作表（留念用）': 'av',
  '视频（留念用）': 'av',
  '刺刺广播（留念用）': 'av',
  'WEB广播（留念用）': 'av',
  'GBC广播（留念用）': 'av',
  漫画: 'comic',
  杂志: 'magazine',
  歌曲翻译: 'song',
  周报: 'weekly',
  直播与转播: 'excluded',
};

export function isArchiveFreeWorksheet(worksheetName: string): boolean {
  return ARCHIVE_FREE_WORKSHEETS.has(worksheetName.trim());
}

/**
 * 按《无名字幕组工作量统计标准 v1》将工作表归入 5 大类或 excluded。
 * 既支持现有工作表精确匹配，也支持未来新建工作表按名称特征自动归类。
 */
export function classifyWorksheet(worksheetName: string, kind: 'task' | 'free'): WorkloadCategory {
  const name = worksheetName.trim();
  const exact = EXACT_WORKSHEET_CATEGORIES[name];
  if (exact) return exact;

  if (kind === 'free') {
    return 'excluded';
  }
  if (/直播|转播/.test(name)) return 'excluded';
  if (/周报/.test(name)) return 'weekly';
  if (/漫画/.test(name)) return 'comic';
  if (/杂志|访谈|公式书|fanbook|专栏/i.test(name)) return 'magazine';
  if (/歌曲|歌词|音乐|单曲|专辑/.test(name)) return 'song';
  // 默认制作工作表归入音视频类（如未来新建的切片/长视频/广播/动画等）
  return 'av';
}

export function mapStageColumnToStandard(
  category: WorkloadCategory,
  columnName: string,
): StandardWorkloadStage | null {
  const c = columnName.trim();
  if (!c) return null;

  if (category === 'av') {
    if (c === '时轴' || c === '轴' || c === '打轴' || c === '填轴支援' || c.startsWith('打轴 ')) {
      return 'timing';
    }
    if (c === '翻译' || c === '新内容翻译' || c.startsWith('翻译 ')) {
      return 'trans';
    }
    if (c === '校对' || c === '轴校' || c === '2校' || c === '重置校对' || c.startsWith('1校')) {
      return 'proof';
    }
    if (c === '后期' || c === '特效' || c === '压制') {
      return 'post';
    }
    return null;
  }

  if (category === 'comic' || category === 'magazine') {
    if (c === '翻译') return 'trans';
    if (c === '校对') return 'proof';
    if (c === '嵌字/排版' || c === '嵌字') return 'typeset';
    return null;
  }

  if (category === 'song') {
    if (c === '全曲翻译' || c === '翻译') return 'trans';
    if (c === '校对') return 'proof';
    return null;
  }

  if (category === 'weekly') {
    if (c === '编辑' || c === '制作' || c === '美工' || c === '字幕') {
      return 'weekly_part';
    }
    return null;
  }

  return null;
}

const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff]/;
const JP_CHAR_RE = /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff\u3005]/g;
const CN_CHAR_RE = /[\u4e00-\u9fff]/g;

/**
 * 逐行区分日文行（含平假名/片假名）与中文行，分别统计日文字数与中文字数。
 */
export function countJpAndCnChars(text: string): { jpChars: number; cnChars: number } {
  let jpChars = 0;
  let cnChars = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (KANA_RE.test(line)) {
      const m = line.match(JP_CHAR_RE);
      if (m) jpChars += m.length;
    } else {
      const m = line.match(CN_CHAR_RE);
      if (m) cnChars += m.length;
    }
  }
  return { jpChars, cnChars };
}

function parseAssTimestampSec(ts: string): number {
  const m = ts.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const frac = m[4] ? Number(`0.${m[4]}`) : 0;
  return h * 3600 + min * 60 + sec + frac;
}

export function parseAssText(text: string): {
  cnChars: number;
  jpChars: number;
  durationSec: number;
} {
  let maxNormalEndSec = 0;
  let maxAnyEndSec = 0;
  const dialogueLines: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.startsWith('Dialogue:')) continue;
    const body = rawLine.slice('Dialogue:'.length);
    // Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
    let commas = 0;
    let textStart = -1;
    for (let i = 0; i < body.length; i++) {
      if (body[i] === ',') {
        commas++;
        if (commas === 9) {
          textStart = i + 1;
          break;
        }
      }
    }
    if (textStart < 0) continue;

    const meta = body.slice(0, textStart - 1).split(',');
    const startSec = parseAssTimestampSec(meta[1] ?? '');
    const endSec = parseAssTimestampSec(meta[2] ?? '');
    const style = (meta[3] ?? '').trim();
    const rawText = body.slice(textStart);

    // 跳过矢量绘图/遮罩路径行（如 {\p1}m 0 0 l ...）
    if (/\\p[1-9]/.test(rawText)) continue;

    const cleaned = rawText
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, ' ');
    dialogueLines.push(cleaned);

    if (endSec > 0 && endSec < 24 * 3600) {
      if (endSec > maxAnyEndSec) {
        maxAnyEndSec = endSec;
      }
      // 过滤从 0:00:00 硬编码到 1:00:00 的画布标题/遮罩占位层，避免把短片误算成 60 分钟
      const isHourPlaceholder =
        startSec === 0 &&
        (endSec === 3600 || endSec === 3599) &&
        (/遮罩|mask|标题|title|logo|水印/i.test(style) || cleaned.trim().length <= 40);
      if (!isHourPlaceholder && endSec > maxNormalEndSec) {
        maxNormalEndSec = endSec;
      }
    }
  }

  const { jpChars, cnChars } = countJpAndCnChars(dialogueLines.join('\n'));
  const finalDuration = maxNormalEndSec > 0 ? maxNormalEndSec : maxAnyEndSec;
  return {
    cnChars,
    jpChars,
    durationSec: Math.round(finalDuration),
  };
}

export function parseSrtText(text: string): {
  cnChars: number;
  jpChars: number;
  durationSec: number;
} {
  let maxEndSec = 0;
  const contentLines: string[] = [];
  const timeRe =
    /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^\d+$/.test(line)) continue;
    const tm = line.match(timeRe);
    if (tm) {
      const endSec =
        Number(tm[5]) * 3600 + Number(tm[6]) * 60 + Number(tm[7]) + Number(`0.${tm[8]}`);
      if (endSec > maxEndSec && endSec < 24 * 3600) {
        maxEndSec = endSec;
      }
      continue;
    }
    contentLines.push(line.replace(/<[^>]+>/g, ''));
  }

  const { jpChars, cnChars } = countJpAndCnChars(contentLines.join('\n'));
  return {
    cnChars,
    jpChars,
    durationSec: Math.round(maxEndSec),
  };
}

export function parsePlainText(text: string): { cnChars: number; jpChars: number } {
  return countJpAndCnChars(text);
}

/**
 * 解析 .docx（ZIP 内的 word/document.xml）提取段落文本并统计日中字数。
 */
export function parseDocxBuffer(buf: Buffer): { cnChars: number; jpChars: number } {
  const entries = unzipSync(new Uint8Array(buf));
  const docXmlBytes = entries['word/document.xml'];
  if (!docXmlBytes) {
    return { cnChars: 0, jpChars: 0 };
  }
  const xml = new TextDecoder('utf-8').decode(docXmlBytes);
  // 按段落 <w:p> 切分，再提取每个 <w:t> 中的文本
  const paragraphs: string[] = [];
  const pMatches = xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g);
  for (const pm of pMatches) {
    const pBody = pm[1] ?? '';
    const runs: string[] = [];
    for (const tm of pBody.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
      const raw = (tm[1] ?? '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
      runs.push(raw);
    }
    const line = runs.join('').trim();
    if (line) paragraphs.push(line);
  }
  return countJpAndCnChars(paragraphs.join('\n'));
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

/**
 * 统计 .zip 压缩包内的图片张数（忽略 __MACOSX 与隐藏文件）。
 */
export function parseZipImageCount(buf: Buffer): number {
  const entries = unzipSync(new Uint8Array(buf));
  let count = 0;
  for (const name of Object.keys(entries)) {
    if (name.endsWith('/')) continue;
    if (name.includes('__MACOSX/')) continue;
    const base = name.split('/').pop() ?? '';
    if (base.startsWith('.')) continue;
    if (IMAGE_EXT_RE.test(base)) {
      count++;
    }
  }
  return count;
}

export function isImageFilename(filename: string): boolean {
  return IMAGE_EXT_RE.test(filename.trim());
}

export function isArchiveLegendRow(
  title: string,
  customValues?: Record<string, string | null> | null,
): boolean {
  const t = title.trim();
  if (
    t.startsWith('注：') ||
    t.startsWith('注:') ||
    t === '以下为已发布视频' ||
    t === 'web广播先切片再打轴'
  ) {
    return true;
  }
  if (customValues) {
    for (const v of Object.values(customValues)) {
      const s = v?.trim() ?? '';
      if (s.startsWith('注：') || s.startsWith('注:')) return true;
    }
  }
  return false;
}

export function parseTitleTimeRangeSec(title: string | null | undefined): number {
  if (!title) return 0;
  const s = title.replace(/：/g, ':').trim();
  if (!s) return 0;

  // HH:MM:SS - HH:MM:SS
  const hmsRange = s.match(/(\d+):(\d{1,2}):(\d{1,2})\s*[-~～–—]+\s*(\d+):(\d{1,2}):(\d{1,2})/);
  if (hmsRange) {
    const t1 = Number(hmsRange[1]) * 3600 + Number(hmsRange[2]) * 60 + Number(hmsRange[3]);
    const t2 = Number(hmsRange[4]) * 3600 + Number(hmsRange[5]) * 60 + Number(hmsRange[6]);
    if (t2 > t1) return t2 - t1;
  }

  // MM:SS - MM:SS
  const msRange = s.match(/(\d{1,3}):(\d{2})\s*[-~～–—]+\s*(\d{1,3}):(\d{2})/);
  if (msRange) {
    const t1 = Number(msRange[1]) * 60 + Number(msRange[2]);
    const t2 = Number(msRange[3]) * 60 + Number(msRange[4]);
    if (t2 > t1) return t2 - t1;
  }

  return 0;
}

export function parseDurationSec(val: string | null | undefined): number {
  if (!val) return 0;
  const s = val.replace(/：/g, ':').trim();
  if (!s) return 0;

  // Time range like 0:00:00 - 0:30:00 or 00:00 - 05:00
  const rangeSec = parseTitleTimeRangeSec(s);
  if (rangeSec > 0) return rangeSec;

  const hms = s.match(/(\d+):(\d{1,2}):(\d{1,2})/);
  if (hms) {
    return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  }

  const ms = s.match(/(\d+):(\d{1,2})/);
  if (ms) {
    return Number(ms[1]) * 60 + Number(ms[2]);
  }

  const minSec = s.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分|min|m)(?:\s*(\d+)\s*(?:秒|sec|s))?/i);
  if (minSec) {
    return Math.round(Number(minSec[1]) * 60 + (minSec[2] ? Number(minSec[2]) : 0));
  }

  const secOnly = s.match(/(\d+(?:\.\d+)?)\s*(?:秒|sec|s)/i);
  if (secOnly) {
    return Math.round(Number(secOnly[1]));
  }

  const num = Number(s);
  if (Number.isFinite(num) && num > 0) {
    return num < 600 ? Math.round(num * 60) : Math.round(num);
  }
  return 0;
}

export function parseTitlePageRange(title: string): number {
  const m = title.match(/(?:P|p)?(\d{1,3})\s*(?:--|-|~|～)\s*(?:P|p)?(\d{1,3})/);
  if (!m) return 0;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (b > a && b - a <= 200) {
    return b - a + 1;
  }
  return 0;
}

const IGNORED_FREE_TOKENS = new Set([
  '-',
  '/',
  '无',
  '待定',
  '未定',
  'N/A',
  'n/a',
  '暂缺',
  '略',
  '无需求',
  '已完',
  '完成',
  '已校',
  'ok',
  'OK',
  '不用翻',
  '无需重制',
]);

export function splitFreeTextNames(text: string | null | undefined): string[] {
  if (!text) return [];
  const cleaned = text.trim().replace(/[（(][^）)]*[）)]/g, '');
  if (!cleaned || IGNORED_FREE_TOKENS.has(cleaned)) return [];
  const out: string[] = [];
  for (const part of cleaned.split(/[,，、/&+＋|\s]+/)) {
    const p = part.trim();
    if (p && !IGNORED_FREE_TOKENS.has(p) && !/^[\d.※=]+$/.test(p) && !out.includes(p)) {
      out.push(p);
    }
  }
  return out;
}
