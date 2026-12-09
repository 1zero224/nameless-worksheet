import type { WorkloadCategory } from '@nw/shared';

export interface AiJudgeAttachmentCandidate {
  index: number;
  filename: string;
  ext: string;
  cnChars: number;
  jpChars: number;
  durationSec: number;
}

export interface AiJudgeInput {
  worksheetName: string;
  defaultCategory: WorkloadCategory;
  title: string;
  divisionNote: string;
  stageNotes: string[];
  aiReasons: string[];
  attachments: AiJudgeAttachmentCandidate[];
}

export interface AiJudgeResult {
  category?: WorkloadCategory;
  selectedAttachmentIndex?: number;
  note?: string;
}

const VALID_CATEGORIES = new Set<WorkloadCategory>([
  'av',
  'comic',
  'magazine',
  'song',
  'weekly',
  'excluded',
]);

/**
 * 可选 AI 语义裁判：仅在规则层检测到歧义（多候选附件选终稿、MV 归类、总集篇/特殊备注）且配置了 API Key 时调用。
 * 绝不用于数具体字数，只负责做离散分类与定稿选择。
 */
export async function runWorkloadAiJudge(
  input: AiJudgeInput,
  opts: { apiKey: string; model: string },
): Promise<AiJudgeResult | null> {
  const prompt = [
    '你是无名字幕组工作量统计系统的语义裁判。请根据以下任务信息输出严格 JSON：',
    '- category: "av" | "comic" | "magazine" | "song" | "weekly" | "excluded"（注意：MV熟肉只归 "song"；非漫画图文归 "excluded"）',
    '- selectedAttachmentIndex: 若存在多个候选附件，返回最像“终稿/定稿”的附件 index（整数），否则 null',
    '- note: 一句简短中文判断依据（不超过40字）',
    '',
    `任务数据：${JSON.stringify(input)}`,
  ].join('\n');

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(opts.model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;

    const parsed = JSON.parse(text) as {
      category?: unknown;
      selectedAttachmentIndex?: unknown;
      note?: unknown;
    };
    const out: AiJudgeResult = {};
    if (
      typeof parsed.category === 'string' &&
      VALID_CATEGORIES.has(parsed.category as WorkloadCategory)
    ) {
      out.category = parsed.category as WorkloadCategory;
    }
    if (
      typeof parsed.selectedAttachmentIndex === 'number' &&
      Number.isInteger(parsed.selectedAttachmentIndex) &&
      parsed.selectedAttachmentIndex >= 0 &&
      parsed.selectedAttachmentIndex < input.attachments.length
    ) {
      out.selectedAttachmentIndex = parsed.selectedAttachmentIndex;
    }
    if (typeof parsed.note === 'string' && parsed.note.trim()) {
      out.note = parsed.note.trim().slice(0, 80);
    }
    return out;
  } catch {
    return null;
  }
}
