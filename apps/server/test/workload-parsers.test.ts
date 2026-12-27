import { zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildWbiMixinKey,
  clearBiliCache,
  fetchBiliDynamicPicCount,
  fetchBiliVideoDurationSec,
  signWbiParams,
} from '../src/workload/bili.js';
import {
  classifyWorksheet,
  countJpAndCnChars,
  findZipCentralDirectoryInfo,
  mapStageColumnToStandard,
  parseAssText,
  parseDocxBuffer,
  parseDurationSec,
  parseLrcText,
  parseMarkdownText,
  parsePlainText,
  parseSrtText,
  parseTitlePageRange,
  parseZipCentralDirectoryImageCount,
  parseZipImageCount,
  parseZipImageCountFromBuffer,
} from '../src/workload/parsers.js';

describe('workload parsers', () => {
  it('classifies worksheets according to v1 standard', () => {
    expect(classifyWorksheet('长视频全熟', 'task')).toBe('av');
    expect(classifyWorksheet('刺刺广播2025-2026', 'task')).toBe('av');
    expect(classifyWorksheet('动漫工作表（留念用）', 'free')).toBe('av');
    expect(classifyWorksheet('漫画', 'task')).toBe('comic');
    expect(classifyWorksheet('杂志', 'task')).toBe('magazine');
    expect(classifyWorksheet('歌曲翻译', 'task')).toBe('song');
    expect(classifyWorksheet('周报', 'task')).toBe('weekly');
    expect(classifyWorksheet('直播与转播', 'task')).toBe('excluded');
    expect(classifyWorksheet('⭐翻译对照表⭐', 'free')).toBe('excluded');
  });

  it('maps stages and excludes auxiliary columns', () => {
    expect(mapStageColumnToStandard('av', '时轴')).toBe('timing');
    expect(mapStageColumnToStandard('av', '后期')).toBe('post');
    expect(mapStageColumnToStandard('av', '压制')).toBe('post');
    expect(mapStageColumnToStandard('av', '切片')).toBeNull();
    expect(mapStageColumnToStandard('av', '美工/封面')).toBeNull();
    expect(mapStageColumnToStandard('av', '标题')).toBeNull();
    expect(mapStageColumnToStandard('av', '剪辑')).toBeNull();

    expect(mapStageColumnToStandard('comic', '校对')).toBe('proof');
    expect(mapStageColumnToStandard('comic', '嵌字/排版')).toBe('typeset');

    expect(mapStageColumnToStandard('song', '全曲翻译')).toBe('trans');
    expect(mapStageColumnToStandard('song', '校对')).toBe('proof');
    expect(mapStageColumnToStandard('song', '初版')).toBeNull();
    expect(mapStageColumnToStandard('song', '润色')).toBeNull();

    expect(mapStageColumnToStandard('weekly', '编辑')).toBe('weekly_part');
    expect(mapStageColumnToStandard('weekly', '美工')).toBe('weekly_part');
  });

  it('parses ASS dialogues, strips override tags, and extracts max end duration', () => {
    const ass = [
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.00,0:00:05.50,Default,,0,0,0,,{\\an8}你好世界\\Nこんにちは世界',
      'Dialogue: 0,0:10:00.00,0:12:30.00,Default,,0,0,0,,测试字幕六字',
    ].join('\n');
    const res = parseAssText(ass);
    expect(res.durationSec).toBe(750);
    expect(res.cnChars).toBe(10); // 你好世界(4) + 测试字幕六字(6)
    expect(res.jpChars).toBe(7); // こんにちは世界(7)
  });

  it('ignores ASS vector drawing lines and 1-hour mask/title placeholder timestamps', () => {
    const ass = [
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:00.00,1:00:00.00,遮罩-gbc,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100 0 100',
      'Dialogue: 0,0:00:00.00,1:00:00.00,遮罩-gbc,,0,0,0,,理名养成记录第六期',
      'Dialogue: 0,0:00:06.05,0:00:35.54,Default,,0,0,0,,真正对白正文',
    ].join('\n');
    const res = parseAssText(ass);
    expect(res.durationSec).toBe(36);
    expect(res.cnChars).toBe(15); // 理名养成记录第六期(9) + 真正对白正文(6)
  });

  it('parses SRT subtitles accurately', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:02:00,000',
      '中文对白四字',
      '',
      '2',
      '00:02:01,000 --> 00:03:00,000',
      'ありがとう',
    ].join('\n');
    const res = parseSrtText(srt);
    expect(res.durationSec).toBe(180);
    expect(res.cnChars).toBe(6);
    expect(res.jpChars).toBe(5);
  });

  it('parses DOCX paragraphs and counts JP/CN chars', () => {
    const xml =
      '<w:document><w:body>' +
      '<w:p><w:r><w:t>日本語のテスト</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>中文翻译正文</w:t></w:r></w:p>' +
      '</w:body></w:document>';
    const zipped = zipSync({
      'word/document.xml': new TextEncoder().encode(xml),
    });
    const res = parseDocxBuffer(Buffer.from(zipped));
    expect(res.jpChars).toBe(7);
    expect(res.cnChars).toBe(6);
  });

  it('counts images inside a ZIP pack ignoring __MACOSX', () => {
    const zipped = zipSync({
      'comic/01.png': new Uint8Array([1]),
      'comic/02.jpg': new Uint8Array([1]),
      'comic/readme.txt': new Uint8Array([1]),
      '__MACOSX/comic/._01.png': new Uint8Array([1]),
    });
    expect(parseZipImageCount(Buffer.from(zipped))).toBe(2);
  });

  it('parses durations, time ranges, and magazine page ranges', () => {
    expect(parseDurationSec('0:00:00 - 0:30:00')).toBe(1800);
    expect(parseDurationSec('12:30')).toBe(750);
    expect(parseDurationSec('01:02:03')).toBe(3723);
    expect(parseTitlePageRange('公式书 (006--046)')).toBe(41);
    expect(countJpAndCnChars('テスト\n中文')).toEqual({ jpChars: 3, cnChars: 2 });
  });

  it('parses Markdown and LRC without stripping Aegisub tags in plain text', () => {
    const md = [
      '# 访谈标题',
      '> 日本語の引用',
      '[链接文字](https://example.com) **中文正文**',
      '```',
      '```',
    ].join('\n');
    const mdRes = parseMarkdownText(md);
    expect(mdRes.jpChars).toBe(6); // 日本語の引用
    expect(mdRes.cnChars).toBe(12); // 访谈标题(4) + 链接文字(4) + 中文正文(4)

    const lrc = [
      '[ti:名もなき何もかも]',
      '[ar:トゲナシトゲアリ]',
      '[00:12.50]あいうえお',
      '[03:45.20]中文歌词六字',
    ].join('\n');
    const lrcRes = parseLrcText(lrc);
    expect(lrcRes.jpChars).toBe(5);
    expect(lrcRes.cnChars).toBe(6);
    expect(lrcRes.durationSec).toBe(225);

    // parsePlainText 不应硬洗 Aegisub 标签，保持纯文本原样统计
    const rawTxt = '{\\an8}测试\\N文本';
    expect(parsePlainText(rawTxt)).toEqual(countJpAndCnChars(rawTxt));
  });

  it('scans ZIP Central Directory directly without decompressing entries', () => {
    const zipped = zipSync({
      'pack/001.png': new Uint8Array(64),
      'pack/002.JPG': new Uint8Array(64),
      'pack/003.webp': new Uint8Array(64),
      'pack/notes.txt': new Uint8Array(16),
      'pack/.hidden.png': new Uint8Array(16),
      '__MACOSX/pack/._001.png': new Uint8Array(16),
    });
    const buf = Buffer.from(zipped);
    const cdInfo = findZipCentralDirectoryInfo(buf, buf.length);
    expect(cdInfo).not.toBeNull();
    if (!cdInfo) throw new Error('expected cdInfo');
    const cdBuf = buf.subarray(cdInfo.offset, cdInfo.offset + cdInfo.size);
    expect(parseZipCentralDirectoryImageCount(cdBuf)).toBe(3);
    expect(parseZipImageCountFromBuffer(buf)).toBe(3);
  });
});

describe('bili fetcher resilience & caching', () => {
  afterEach(() => {
    clearBiliCache();
    vi.restoreAllMocks();
  });

  it('builds 32-char WBI mixin key and signs query params with w_rid and wts', () => {
    const imgKey = '7cd084941338484aae1ad9425b84077c';
    const subKey = '4932caff0ff746eab6f01bf08b70ac45';
    const mixinKey = buildWbiMixinKey(imgKey, subKey);
    expect(mixinKey).toBe('ea1db124af3c7062474693fa704f4ff8');
    const signed = signWbiParams({ bvid: 'BV1xx411c7mD' }, mixinKey, 1700000000);
    expect(signed).toContain('bvid=BV1xx411c7mD');
    expect(signed).toContain('web_location=1550101');
    expect(signed).toContain('wts=1700000000');
    expect(signed).toMatch(/&w_rid=[0-9a-f]{32}$/);
  });

  it('prewarms buvid + WBI, retries on HTTP 412 without caching null, and caches valid results', async () => {
    let viewCalls = 0;
    let lastViewUrl = '';
    let lastViewHeaders: Record<string, string> | undefined;

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/x/frontend/finger/spi')) {
        return new Response(JSON.stringify({ code: 0, data: { b_3: 'B3_TEST', b_4: 'B4_TEST' } }), {
          status: 200,
        });
      }
      if (url.includes('/x/web-interface/nav')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              wbi_img: {
                img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
                sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
              },
            },
          }),
          { status: 200 },
        );
      }
      viewCalls++;
      lastViewUrl = url;
      lastViewHeaders = init?.headers as Record<string, string> | undefined;
      if (viewCalls <= 3) {
        return new Response('Precondition Failed', { status: 412 });
      }
      return new Response(JSON.stringify({ code: 0, data: { duration: 420 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 第一次调用连续 3 次 412 -> 返回 null，但不缓存 null
    const first = await fetchBiliVideoDurationSec('BV1xx411c7mD', { retryBaseMs: 2 });
    expect(first).toBeNull();
    expect(viewCalls).toBe(3);

    // 第二次调用接口恢复 -> 成功拿到 420 并写入缓存，且携带 buvid Cookie 与 WBI 签名
    const second = await fetchBiliVideoDurationSec('BV1xx411c7mD', { retryBaseMs: 2 });
    expect(second).toBe(420);
    expect(viewCalls).toBe(4);
    expect(lastViewUrl).toMatch(/w_rid=[0-9a-f]{32}/);
    const headersObj = lastViewHeaders as Record<string, string>;
    expect(headersObj.Cookie).toContain('buvid3=B3_TEST');
    expect(headersObj.Referer).toBe('https://www.bilibili.com/');

    // 第三次调用命中缓存，不再发起网络请求
    const third = await fetchBiliVideoDurationSec('BV1xx411c7mD', { retryBaseMs: 2 });
    expect(third).toBe(420);
    expect(viewCalls).toBe(4);
  });

  it('does not cache dynamic pic count failures and caches positive count', async () => {
    let dynCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/x/frontend/finger/spi')) {
        return new Response(JSON.stringify({ code: 0, data: { b_3: 'B3_DYN', b_4: 'B4_DYN' } }), {
          status: 200,
        });
      }
      dynCalls++;
      if (dynCalls <= 3) {
        return new Response(JSON.stringify({ code: -352 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            item: {
              modules: {
                module_dynamic: {
                  major: { draw: { items: [{}, {}, {}, {}] } },
                },
              },
            },
          },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    // 连续 3 次 -352 风控码触发重试后仍返回 null 且不缓存
    const first = await fetchBiliDynamicPicCount('123456789012', { retryBaseMs: 2 });
    expect(first).toBeNull();
    expect(dynCalls).toBe(3);

    // 下一次调用恢复 -> 成功拿到 4 并写入缓存
    const second = await fetchBiliDynamicPicCount('123456789012', { retryBaseMs: 2 });
    expect(second).toBe(4);
    expect(dynCalls).toBe(4);

    const third = await fetchBiliDynamicPicCount('123456789012', { retryBaseMs: 2 });
    expect(third).toBe(4);
    expect(dynCalls).toBe(4);
  });
});
