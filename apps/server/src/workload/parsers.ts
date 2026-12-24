import {
  type CharCountResult,
  countJpAndCnChars,
  parseAssText,
  parseDurationSec,
  parseTitleTimeRangeSec,
  type WorkloadCategory,
} from '@nw/shared';
import { unzipSync } from 'fflate';

export { countJpAndCnChars, parseAssText, parseDurationSec, parseTitleTimeRangeSec };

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

export function parsePlainText(text: string): CharCountResult {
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
