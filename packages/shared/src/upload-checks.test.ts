import { describe, expect, it } from 'vitest';
import {
  evaluateUploadWarnings,
  isTranslationOrTextSlot,
  parseAssText,
  parseDurationSec,
  parseTitleTimeRangeSec,
} from './upload-checks.js';

describe('upload-checks', () => {
  it('detects suspected raw Japanese .docx/.txt on translation/text slots', () => {
    const warnings = evaluateUploadWarnings({
      filename: 'interview.docx',
      scopeKind: 'stage',
      worksheetName: '杂志',
      stageColumnName: '翻译',
      artifactName: 'interview.docx',
      jpChars: 120,
      cnChars: 10,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.code).toBe('possible_raw_jp');
    expect(warnings[0]?.title).toBe('疑似日文生肉');

    const txtTaskWarnings = evaluateUploadWarnings({
      filename: 'fanbook_note.txt',
      scopeKind: 'task',
      worksheetName: '杂志',
      artifactName: 'fanbook_note.txt',
      jpChars: 60,
      cnChars: 20,
    });
    expect(txtTaskWarnings).toHaveLength(1);
    expect(txtTaskWarnings[0]?.code).toBe('possible_raw_jp');
  });

  it('does not warn on boundary jpChars <= cnChars * 2, short snippets, raw stages, or work/doc scope', () => {
    expect(
      evaluateUploadWarnings({
        filename: 'draft.txt',
        scopeKind: 'stage',
        stageColumnName: '翻译',
        jpChars: 40,
        cnChars: 20,
      }),
    ).toHaveLength(0);

    expect(
      evaluateUploadWarnings({
        filename: 'tiny.txt',
        scopeKind: 'stage',
        stageColumnName: '翻译',
        jpChars: 15,
        cnChars: 0,
      }),
    ).toHaveLength(0);

    expect(
      evaluateUploadWarnings({
        filename: 'raw_lyrics.txt',
        scopeKind: 'stage',
        stageColumnName: '日文歌词',
        jpChars: 200,
        cnChars: 0,
      }),
    ).toHaveLength(0);

    expect(isTranslationOrTextSlot({ scopeKind: 'task', worksheetName: '长视频全熟' })).toBe(false);
    expect(
      evaluateUploadWarnings({
        filename: 'raw.docx',
        scopeKind: 'doc',
        artifactName: '通用译稿',
        jpChars: 200,
        cnChars: 0,
      }),
    ).toHaveLength(0);
  });

  it('detects .ass duration mismatch > 50% against title time range or duration column', () => {
    const tooLong = evaluateUploadWarnings({
      filename: 'full_concert.ass',
      scopeKind: 'task',
      worksheetName: '切片熟肉',
      taskTitle: 'Avoid Note 歌切 00:00 - 04:00',
      assDurationSec: 5400,
    });
    expect(tooLong).toHaveLength(1);
    expect(tooLong[0]?.code).toBe('ass_duration_mismatch');
    expect(tooLong[0]?.message).toContain('标题时间段');

    const tooShort = evaluateUploadWarnings({
      filename: 'short.ass',
      scopeKind: 'stage',
      stageColumnName: '时轴',
      taskTitle: '某节目专访',
      taskDurationRaw: '20:00',
      assDurationSec: 300,
    });
    expect(tooShort).toHaveLength(1);
    expect(tooShort[0]?.code).toBe('ass_duration_mismatch');
    expect(tooShort[0]?.message).toContain('任务时长列');

    // Exact 50% deviation should not warn (> 50% required)
    expect(
      evaluateUploadWarnings({
        filename: 'ok.ass',
        scopeKind: 'task',
        taskTitle: '测试 00:00 - 10:00',
        assDurationSec: 900,
      }),
    ).toHaveLength(0);

    // Title time range takes precedence over 时长 column
    expect(
      evaluateUploadWarnings({
        filename: 'match_title.ass',
        scopeKind: 'task',
        taskTitle: 'P1 00:00 - 10:00',
        taskDurationRaw: '02:00:00',
        assDurationSec: 620,
      }),
    ).toHaveLength(0);
  });

  it('shares ASS and duration helpers accurately', () => {
    expect(parseTitleTimeRangeSec('P1 0：00：00 - 0：19：58')).toBe(1198);
    expect(parseDurationSec('22min25s')).toBe(1345);
    const parsed = parseAssText(
      [
        '[Events]',
        'Dialogue: 0,0:00:00.00,1:00:00.00,遮罩-gbc,,0,0,0,,{\\p1}m 0 0 l 100 0',
        'Dialogue: 0,0:00:01.00,0:03:00.00,Default,,0,0,0,,你好',
      ].join('\n'),
    );
    expect(parsed.durationSec).toBe(180);
  });
});
