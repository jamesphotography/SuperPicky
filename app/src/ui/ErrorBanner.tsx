import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, Copy, X } from "lucide-react";
import clsx from "clsx";
import { IconButton } from "./Button";
import { ICON } from "./Icon";

async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Fallback for WebViews where navigator.clipboard may require extra focus/gesture
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } finally {
      document.body.removeChild(ta);
    }
  }
}

export interface ErrorBannerProps {
  /** Plain error text (rendered when `children` is omitted, and copied by default). */
  message?: string;
  /** Override the exact text copied to clipboard (useful when `children` has custom markup). */
  copyText?: string;
  children?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  compact?: boolean;
  className?: string;
}

export function ErrorBanner({
  message,
  copyText,
  children,
  actions,
  onDismiss,
  compact = false,
  className,
}: ErrorBannerProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const payload = copyText ?? message ?? "";

  const handleCopy = () => {
    if (!payload) return;
    void copyTextToClipboard(payload).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      role="alert"
      className={clsx(
        "flex items-start gap-2 rounded-md bg-reject/15 text-reject",
        compact ? "px-2.5 py-1.5 text-xs" : "px-3 py-2 text-sm",
        className,
      )}
    >
      <AlertTriangle size={compact ? ICON.sm : ICON.md} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1 select-text cursor-text break-words">
        {children ?? message}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {actions}
        {payload && (
          <button
            type="button"
            onClick={handleCopy}
            title={copied ? t("error.copied") : t("error.copy")}
            className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-xs font-medium text-reject/90 transition-colors hover:bg-reject/20 hover:text-reject"
          >
            {copied ? <Check size={ICON.sm} /> : <Copy size={ICON.sm} />}
            <span>{copied ? t("error.copied") : t("error.copy")}</span>
          </button>
        )}
        {onDismiss && (
          <IconButton icon={X} label={t("send.dismiss")} size="sm" onClick={onDismiss} />
        )}
      </div>
    </div>
  );
}
