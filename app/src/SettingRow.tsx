import type { ReactNode } from "react";

/** 设置窗口里的一项：上面是名称，下面是选项 / One item of the settings window: its label above its control. */
export function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-text-secondary">{label}</span>
      {children}
    </div>
  );
}
