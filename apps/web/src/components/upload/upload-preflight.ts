import {
  countJpAndCnChars,
  evaluateUploadWarnings,
  parseAssText,
  type UploadCheckContext,
  type UploadWarning,
} from '@nw/shared';

const MAX_PREFLIGHT_BYTES = 20 * 1024 * 1024;
const EOCD_SIGNATURE = 0x06054b50;
const CEN_SIGNATURE = 0x02014b50;
const LOC_SIGNATURE = 0x04034b50;

function scoreDecodedText(text: string): number {
  let bad = 0;
  let goodCjk = 0;
  const limit = Math.min(text.length, 4000);
  for (let i = 0; i < limit; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) {
      bad += 10;
    } else if (code < 0x09 || (code >= 0x0e && code < 0x20)) {
      bad += 5;
    } else if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0x3000 && code <= 0x303f)
    ) {
      goodCjk += 2;
    }
  }
  return goodCjk - bad;
}

export function decodeBytesSmart(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(bytes);
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // 非 UTF-8，回退比较 GB18030 与 Shift-JIS
  }

  let bestText = '';
  let bestScore = -Infinity;
  for (const enc of ['gb18030', 'shift-jis'] as const) {
    try {
      const decoded = new TextDecoder(enc, { fatal: false }).decode(bytes);
      const score = scoreDecodedText(decoded);
      if (score > bestScore) {
        bestScore = score;
        bestText = decoded;
      }
    } catch {
      // ignore unsupported decoder
    }
  }
  return bestText || new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream unavailable');
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * 从 .docx ZIP 字节中提取 word/document.xml 段落纯文本（无第三方依赖）。
 */
export async function extractDocxTextFromBytes(zipBytes: Uint8Array): Promise<string> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const minEocd = Math.max(0, zipBytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = zipBytes.byteLength - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return '';

  const cdEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  let pos = cdOffset;
  const utf8 = new TextDecoder('utf-8');

  for (let idx = 0; idx < cdEntries && pos + 46 <= zipBytes.byteLength; idx++) {
    if (view.getUint32(pos, true) !== CEN_SIGNATURE) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const nameStart = pos + 46;
    const name = utf8.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    pos = nameStart + nameLen + extraLen + commentLen;

    if (name !== 'word/document.xml') continue;
    if (localHeaderOffset + 30 > zipBytes.byteLength) return '';
    if (view.getUint32(localHeaderOffset, true) !== LOC_SIGNATURE) return '';

    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > zipBytes.byteLength) return '';

    const rawEntry = zipBytes.subarray(dataStart, dataStart + compSize);
    const xmlBytes =
      method === 0 ? rawEntry : method === 8 ? await inflateRaw(rawEntry) : new Uint8Array();
    if (xmlBytes.byteLength === 0) return '';

    const xml = utf8.decode(xmlBytes);
    const paragraphs: string[] = [];
    for (const pm of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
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
    return paragraphs.join('\n');
  }

  return '';
}

export async function analyzeUploadFileWarnings(
  file: File,
  context: Omit<UploadCheckContext, 'filename' | 'jpChars' | 'cnChars' | 'assDurationSec'>,
): Promise<UploadWarning[]> {
  if (context.scopeKind !== 'task' && context.scopeKind !== 'stage') {
    return [];
  }
  if (file.size <= 0 || file.size > MAX_PREFLIGHT_BYTES) {
    return [];
  }

  const lower = file.name.trim().toLowerCase();
  try {
    if (lower.endsWith('.ass')) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseAssText(decodeBytesSmart(bytes));
      return evaluateUploadWarnings({
        ...context,
        filename: file.name,
        assDurationSec: parsed.durationSec,
      });
    }
    if (lower.endsWith('.txt')) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const counts = countJpAndCnChars(decodeBytesSmart(bytes));
      return evaluateUploadWarnings({
        ...context,
        filename: file.name,
        ...counts,
      });
    }
    if (lower.endsWith('.docx')) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const text = await extractDocxTextFromBytes(bytes);
      const counts = countJpAndCnChars(text);
      return evaluateUploadWarnings({
        ...context,
        filename: file.name,
        ...counts,
      });
    }
  } catch {
    // 预检失败不阻塞正常上传
    return [];
  }
  return [];
}
