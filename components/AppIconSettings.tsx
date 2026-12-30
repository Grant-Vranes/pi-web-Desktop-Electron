"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { isValidSvgText } from "@/lib/app-icon";
import { applyAppIcon, fetchAppIconStatus, resetAppIcon, type AppIconStatus } from "@/lib/app-icon-client";
import { errorMessage } from "@/lib/errors";
import { ConfigButton } from "./SettingsUi";

type Message = { kind: "ok" | "error"; text: string } | null;

/**
 * Settings › General › App icon: pick an SVG and install it as the user-level
 * hicolor override the Linux dock resolves ahead of the deb's root-owned icon.
 * Rendered only where the server runs on Linux; on other platforms the status
 * answers `supported: false` and the section shows nothing.
 */
export function AppIconSettings() {
  const { t } = useI18n();
  const [status, setStatus] = useState<AppIconStatus | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAppIconStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        // A failed status probe hides the section rather than blocking General.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const chooseFile = useCallback(async (file: File | undefined) => {
    setMessage(null);
    if (!file) return;
    try {
      const svg = await file.text();
      if (!isValidSvgText(svg)) throw new Error("invalid-svg");
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      setSelected(svg);
      setPreview(url);
    } catch {
      setSelected(null);
      setPreview(null);
      setMessage({ kind: "error", text: t("settings.appIconInvalid") });
    }
  }, [t]);

  const apply = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    setMessage(null);
    try {
      setStatus(await applyAppIcon(selected));
      setMessage({ kind: "ok", text: t("settings.appIconApplied") });
      setSelected(null);
      setPreview(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (error) {
      setMessage({ kind: "error", text: `${t("settings.appIconFailed")} ${errorMessage(error)}` });
    } finally {
      setBusy(false);
    }
  }, [selected, t]);

  const reset = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      setStatus(await resetAppIcon());
      setMessage({ kind: "ok", text: t("settings.appIconResetDone") });
    } catch (error) {
      setMessage({ kind: "error", text: `${t("settings.appIconFailed")} ${errorMessage(error)}` });
    } finally {
      setBusy(false);
    }
  }, [t]);

  if (!status?.supported) return null;

  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.appIcon")}</h3>
      <p className="settings-general-description">{t("settings.appIconDescription")}</p>
      <div className="settings-shell-option">
        <span>{status.installed ? t("settings.appIconCustom") : t("settings.appIconDefault")}</span>
        <span className="settings-app-icon-actions">
          {preview && (
            // eslint-disable-next-line @next/next/no-img-element -- a local SVG preview the user just picked
            <img className="settings-app-icon-preview" src={preview} alt="" aria-hidden="true" />
          )}
          <ConfigButton
            variant="secondary"
            size="small"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            {t("settings.appIconChoose")}
          </ConfigButton>
          {status.installed && (
            <ConfigButton variant="ghost" size="small" disabled={busy} onClick={() => void reset()}>
              {t("settings.appIconReset")}
            </ConfigButton>
          )}
        </span>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/svg+xml,.svg"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => void chooseFile(event.target.files?.[0])}
        />
      </div>
      {selected && (
        <div className="settings-shell-option">
          <span>{t("settings.appIconSelected")}</span>
          <ConfigButton variant="secondary" size="small" disabled={busy} onClick={() => void apply()}>
            {busy ? t("settings.appIconSetting") : t("settings.appIconApply")}
          </ConfigButton>
        </div>
      )}
      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className="settings-general-error" style={message.kind === "ok" ? { color: "var(--accent)" } : undefined}>
          {message.text}
        </p>
      )}
    </section>
  );
}
