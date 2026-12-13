import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  classifyWorksheet,
  countJpAndCnChars,
  mapStageColumnToStandard,
  parseAssText,
  parseDocxBuffer,
  parseDurationSec,
  parseSrtText,
  parseTitlePageRange,
  parseZipImageCount,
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
});
