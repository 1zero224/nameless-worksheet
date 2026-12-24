import { describe, expect, it } from 'vitest';
import {
  analyzeUploadFileWarnings,
  decodeBytesSmart,
  extractDocxTextFromBytes,
} from './upload-preflight.js';

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** 构造仅包含单个 STORE 条目的最小合法 ZIP（用于验证浏览器端 .docx 解压解析） */
function buildStoredZip(filename: string, content: string): Uint8Array {
  const enc = new TextEncoder();
  const nameBytes = enc.encode(filename);
  const dataBytes = enc.encode(content);
  const crc = crc32(dataBytes);

  const localLen = 30 + nameBytes.length + dataBytes.length;
  const cdLen = 46 + nameBytes.length;
  const totalLen = localLen + cdLen + 22;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);

  // Local file header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(8, 0, true); // STORE
  view.setUint32(14, crc, true);
  view.setUint32(18, dataBytes.length, true);
  view.setUint32(22, dataBytes.length, true);
  view.setUint16(26, nameBytes.length, true);
  out.set(nameBytes, 30);
  out.set(dataBytes, 30 + nameBytes.length);

  // Central directory header
  const cdPos = localLen;
  view.setUint32(cdPos, 0x02014b50, true);
  view.setUint16(cdPos + 4, 20, true);
  view.setUint16(cdPos + 6, 20, true);
  view.setUint16(cdPos + 10, 0, true); // STORE
  view.setUint32(cdPos + 16, crc, true);
  view.setUint32(cdPos + 20, dataBytes.length, true);
  view.setUint32(cdPos + 24, dataBytes.length, true);
  view.setUint16(cdPos + 28, nameBytes.length, true);
  view.setUint32(cdPos + 42, 0, true);
  out.set(nameBytes, cdPos + 46);

  // End of central directory
  const eocdPos = localLen + cdLen;
  view.setUint32(eocdPos, 0x06054b50, true);
  view.setUint16(eocdPos + 8, 1, true);
  view.setUint16(eocdPos + 10, 1, true);
  view.setUint32(eocdPos + 12, cdLen, true);
  view.setUint32(eocdPos + 16, cdPos, true);

  return out;
}

describe('upload-preflight', () => {
  it('extracts text from .docx and warns on suspected raw Japanese in translation stage', async () => {
    const jpSentence = 'これは日本語のインタビュー原文のテスト文章です。'.repeat(2);
    const xml = `<w:document><w:body><w:p><w:r><w:t>${jpSentence}</w:t></w:r></w:p></w:body></w:document>`;
    const zipBytes = buildStoredZip('word/document.xml', xml);
    expect(await extractDocxTextFromBytes(zipBytes)).toContain('インタビュー');

    const copy = new Uint8Array(zipBytes.byteLength);
    copy.set(zipBytes);
    const file = new File([copy], 'raw_interview.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const warnings = await analyzeUploadFileWarnings(file, {
      scopeKind: 'stage',
      worksheetName: '杂志',
      stageColumnName: '翻译',
      artifactName: 'raw_interview.docx',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.code).toBe('possible_raw_jp');
  });

  it('warns when .ass duration deviates > 50% from task title time range', async () => {
    const ass = ['[Events]', 'Dialogue: 0,0:00:00.00,1:30:00.00,Default,,0,0,0,,测试全场轴'].join(
      '\n',
    );
    const file = new File([ass], 'concert_full.ass', { type: 'text/plain' });
    const warnings = await analyzeUploadFileWarnings(file, {
      scopeKind: 'task',
      worksheetName: '切片熟肉',
      taskTitle: 'Avoid Note 歌切 00:00 - 04:00',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.code).toBe('ass_duration_mismatch');
  });

  it('decodes UTF-8 BOM cleanly', () => {
    const text = '你好世界';
    const raw = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]);
    expect(decodeBytesSmart(raw).replace(/^\ufeff/, '')).toBe(text);
  });
});
