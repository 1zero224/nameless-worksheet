export interface CharCountResult {
  jpChars: number;
  cnChars: number;
}

export interface SubtitleParseResult extends CharCountResult {
  durationSec: number;
}

const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff]/;
const JP_CHAR_RE = /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff\u3005]/g;
const CN_CHAR_RE = /[\u4e00-\u9fff]/g;

/**
 * 逐行区分日文行（含平假名/片假名）与中文行，分别统计日文字数与中文字数。
 */
export function countJpAndCnChars(text: string): CharCountResult {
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

/**
 * 解析 .ass 字幕：跳过矢量绘图/遮罩路径行与 0:00:00→1:00:00 占位层，提取有效时长与日中字数。
 * 若最早有效台词起始时间显著偏后（>= 180 秒且占总结束时间 >= 20%），视为中后段分段轴，按跨度（maxEnd - minStart）计入。
 */
export function parseAssText(text: string): SubtitleParseResult {
  let maxNormalEndSec = 0;
  let minNormalStartSec = Number.POSITIVE_INFINITY;
  let maxAnyEndSec = 0;
  let minAnyStartSec = Number.POSITIVE_INFINITY;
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
      if (startSec >= 0 && startSec < minAnyStartSec) {
        minAnyStartSec = startSec;
      }
      // 过滤从 0:00:00 硬编码到 1:00:00 的画布标题/遮罩占位层，避免把短片误算成 60 分钟
      const isHourPlaceholder =
        startSec === 0 &&
        (endSec === 3600 || endSec === 3599) &&
        (/遮罩|mask|标题|title|logo|水印/i.test(style) || cleaned.trim().length <= 40);
      if (!isHourPlaceholder) {
        if (endSec > maxNormalEndSec) {
          maxNormalEndSec = endSec;
        }
        if (startSec >= 0 && startSec < minNormalStartSec) {
          minNormalStartSec = startSec;
        }
      }
    }
  }

  const { jpChars, cnChars } = countJpAndCnChars(dialogueLines.join('\n'));
  const rawMax = maxNormalEndSec > 0 ? maxNormalEndSec : maxAnyEndSec;
  const rawMin = maxNormalEndSec > 0 ? minNormalStartSec : minAnyStartSec;
  const isMidSegment =
    Number.isFinite(rawMin) && rawMax > rawMin && rawMin >= 180 && rawMin / rawMax >= 0.2;
  const finalDuration = isMidSegment ? rawMax - rawMin : rawMax;
  return {
    cnChars,
    jpChars,
    durationSec: Math.round(finalDuration),
  };
}

function parseClockTokenSec(token: string): number | null {
  const parts = token.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 3) {
    const [h = 0, m = 0, s = 0] = parts;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const [m = 0, s = 0] = parts;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  return null;
}

export function parseTitleTimeRangeSec(title: string | null | undefined): number {
  if (!title) return 0;
  const s = title.replace(/：/g, ':').trim();
  if (!s) return 0;

  // 兼容 HH:MM:SS - HH:MM:SS、MM:SS - MM:SS 以及混合格式（如 36:37-01:00:33）
  const rangeRe = /(\d{1,3}:\d{2}(?::\d{2})?)\s*[-~～–—]+\s*(\d{1,3}:\d{2}(?::\d{2})?)/g;
  for (const match of s.matchAll(rangeRe)) {
    const t1 = parseClockTokenSec(match[1] ?? '');
    const t2 = parseClockTokenSec(match[2] ?? '');
    if (t1 !== null && t2 !== null && t2 > t1) {
      return t2 - t1;
    }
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

export type UploadWarningCode = 'possible_raw_jp' | 'ass_duration_mismatch';

export interface UploadWarning {
  code: UploadWarningCode;
  title: string;
  message: string;
}

export interface UploadCheckContext {
  filename: string;
  scopeKind: 'doc' | 'work' | 'task' | 'stage';
  worksheetName?: string | null;
  stageColumnName?: string | null;
  artifactName?: string | null;
  taskTitle?: string | null;
  taskDurationRaw?: string | null;
  jpChars?: number;
  cnChars?: number;
  assDurationSec?: number;
}

const RAW_STAGE_RE = /生肉|原文|日文|raw/i;
const TRANSLATION_STAGE_RE = /翻译|译稿|译|校对|润色|定稿|纯文字|文稿/;
const TRANSLATION_NAME_RE = /译稿|翻译|校对|已校|二校|定稿|中字|熟肉|纯文字|文稿|双语/;
const TEXT_WORKSHEET_RE = /杂志|访谈|公式书|fanbook|歌曲|歌词/i;
const MIN_JP_CHARS_FOR_RAW_WARNING = 20;

function formatDurationBrief(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function isTranslationOrTextSlot(ctx: {
  scopeKind: UploadCheckContext['scopeKind'];
  worksheetName?: string | null;
  stageColumnName?: string | null;
  artifactName?: string | null;
}): boolean {
  const stageName = (ctx.stageColumnName ?? '').trim();
  const artifactName = (ctx.artifactName ?? '').trim();
  const wsName = (ctx.worksheetName ?? '').trim();

  if (stageName && RAW_STAGE_RE.test(stageName)) {
    return false;
  }
  if (stageName && TRANSLATION_STAGE_RE.test(stageName)) {
    return true;
  }
  if (artifactName && TRANSLATION_NAME_RE.test(artifactName)) {
    return true;
  }
  if (ctx.scopeKind === 'task' && wsName && TEXT_WORKSHEET_RE.test(wsName)) {
    return true;
  }
  return false;
}

/**
 * 上传前防错挂校验（非阻塞黄标提醒）：
 * 1. .docx / .txt 疑似日文生肉（jpChars > cnChars * 2 且挂在译稿/纯文字位置）
 * 2. .ass 时长与任务标题时间段或「时长」列偏差 > 50%
 */
export function evaluateUploadWarnings(ctx: UploadCheckContext): UploadWarning[] {
  const warnings: UploadWarning[] = [];
  if (ctx.scopeKind !== 'task' && ctx.scopeKind !== 'stage') {
    return warnings;
  }

  const lowerName = ctx.filename.trim().toLowerCase();
  const isDocOrTxt = lowerName.endsWith('.docx') || lowerName.endsWith('.txt');
  const isAss = lowerName.endsWith('.ass');

  if (isDocOrTxt) {
    const jpChars = ctx.jpChars ?? 0;
    const cnChars = ctx.cnChars ?? 0;
    if (
      jpChars >= MIN_JP_CHARS_FOR_RAW_WARNING &&
      jpChars > cnChars * 2 &&
      isTranslationOrTextSlot(ctx)
    ) {
      warnings.push({
        code: 'possible_raw_jp',
        title: '疑似日文生肉',
        message: `检测到约 ${jpChars} 个日文字符、${cnChars} 个中文字符，且当前挂载在译稿/纯文字位置，请确认未误传日文生肉。`,
      });
    }
  }

  if (isAss) {
    const assSec = ctx.assDurationSec ?? 0;
    const titleRangeSec = parseTitleTimeRangeSec(ctx.taskTitle);
    const colDurSec = parseDurationSec(ctx.taskDurationRaw);
    const expectedSec = titleRangeSec > 0 ? titleRangeSec : colDurSec;
    const sourceLabel = titleRangeSec > 0 ? '标题时间段' : '任务时长列';

    if (assSec > 0 && expectedSec > 0) {
      const ratio = Math.abs(assSec - expectedSec) / expectedSec;
      if (ratio > 0.5) {
        warnings.push({
          code: 'ass_duration_mismatch',
          title: '字幕时长偏差较大',
          message: `该 .ass 有效时长为 ${formatDurationBrief(assSec)}，与${sourceLabel}（${formatDurationBrief(expectedSec)}）偏差 ${Math.round(ratio * 100)}%，请确认未错挂其他视频轴。`,
        });
      }
    }
  }

  return warnings;
}
