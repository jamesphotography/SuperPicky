import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Loader2, Stethoscope, XCircle } from "lucide-react";
import { superpickyDoctor, type EngineDoctorReport } from "./api";
import { useSettings } from "./settings";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, ErrorBanner, ICON } from "./ui";

/** "CoreMLExecutionProvider" → "CoreML". */
function providerName(p: string | null | undefined): string {
  return p ? p.replace(/ExecutionProvider$/, "").replace(/^Dml$/, "DirectML") : "—";
}

/**
 * The SuperPicky engine's health check (`doctor`): versions, which accelerator it will use,
 * whether models, ExifTool and the settings file are in place. The quick check runs when
 * shown; "Deep check" loads each model once and reports GPU or CPU per model.
 */
export function EngineDoctorPanel() {
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const [report, setReport] = useState<EngineDoctorReport | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [running, setRunning] = useState<"quick" | "deep" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (deep: boolean) => {
      setRunning(deep ? "deep" : "quick");
      setError(null);
      try {
        const r = await superpickyDoctor(deep, getSuperPickyConfig(settings, i18n.language));
        setUnsupported(r === null);
        setReport(r);
      } catch (e) {
        setError(String(e));
      } finally {
        setRunning(null);
      }
    },
    [settings, i18n.language],
  );

  useEffect(() => {
    void run(false);
  }, [run]);

  if (unsupported) return <p className="m-0 text-xs text-warning">{t("doctor.unsupported")}</p>;

  return (
    <div className="flex flex-col gap-2 text-xs">
      {error && <ErrorBanner compact message={error} />}
      {report && (
        <>
          <div className="flex items-center gap-1.5 text-sm font-medium">
            {report.ok ? (
              <CheckCircle2 size={ICON.md} className="text-success" />
            ) : (
              <XCircle size={ICON.md} className="text-reject" />
            )}
            <span className={report.ok ? "text-success" : "text-reject"}>
              {report.ok ? t("doctor.ok") : t("doctor.problems")}
            </span>
          </div>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-text-secondary">
            <dt className="text-text-tertiary">{t("doctor.engine")}</dt>
            <dd className="m-0">
              SuperPicky {report.engine.version} · {report.engine.platform}
            </dd>
            <dt className="text-text-tertiary">{t("doctor.runtime")}</dt>
            <dd className="m-0">
              {report.runtime.ok ? `ONNX Runtime ${report.runtime.onnxruntime} · ${providerName(report.runtime.selected)}` : "—"}
            </dd>
            <dt className="text-text-tertiary">ExifTool</dt>
            <dd className="m-0">{report.exiftool.version ?? "—"}</dd>
          </dl>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {report.models.map((m) => {
              const failed = !m.exists || m.load?.ok === false;
              const fellBack = Boolean(m.load?.fallback);
              return (
                <li key={m.component} className="flex items-center gap-1.5">
                  {failed ? (
                    <XCircle size={ICON.sm} className={m.required ? "text-reject" : "text-warning"} />
                  ) : fellBack ? (
                    <AlertTriangle size={ICON.sm} className="text-warning" />
                  ) : (
                    <CheckCircle2 size={ICON.sm} className="text-success" />
                  )}
                  <span className="w-20 text-text-secondary">{m.component}</span>
                  <span className="text-text-tertiary">
                    {m.load?.provider ? providerName(m.load.provider) : m.exists ? t("doctor.present") : t("doctor.missing")}
                  </span>
                </li>
              );
            })}
          </ul>
          {report.problems.length > 0 && (
            <ul className="m-0 flex flex-col gap-1 pl-4">
              {report.problems.map((p, i) => (
                <li key={i} className={p.severity === "error" ? "text-reject" : "text-warning"}>
                  {p.message}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="flex items-center gap-2 pt-1">
        <Button size="sm" variant="secondary" icon={Stethoscope} disabled={running !== null} onClick={() => void run(true)}>
          {running === "deep" ? t("doctor.deepRunning") : t("doctor.deep")}
        </Button>
        {running && <Loader2 size={ICON.sm} className="animate-spin text-text-tertiary" />}
        {!running && <span className="text-text-tertiary">{t("doctor.deepHint")}</span>}
      </div>
    </div>
  );
}
