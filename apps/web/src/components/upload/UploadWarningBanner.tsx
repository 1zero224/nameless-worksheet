import type { UploadWarning } from '@nw/shared';
import { AlertTriangle } from 'lucide-react';

export function UploadWarningBanner({ warnings }: { warnings: UploadWarning[] }) {
  if (warnings.length === 0) return null;

  return (
    <div
      role="alert"
      data-testid="upload-warning-banner"
      className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950"
    >
      {warnings.map((w) => (
        <div key={w.code} className="flex items-start gap-2" data-warning-code={w.code}>
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <div className="min-w-0 space-y-0.5">
            <div className="font-semibold text-amber-900">{w.title}</div>
            <div className="leading-relaxed text-amber-900/90">{w.message}</div>
          </div>
        </div>
      ))}
      <div className="pl-5 text-[11px] text-amber-800/90">
        此提示不阻止上传；如确认文件无误，可直接点击「确认仍要上传」继续。
      </div>
    </div>
  );
}
