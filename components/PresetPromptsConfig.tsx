"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { errorMessage } from "@/lib/errors";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { PRESET_PROMPTS_MAX, PRESET_PROMPT_NAME_MAX, PRESET_PROMPT_TEXT_MAX, type PresetPrompt } from "@/lib/preset-prompts";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigField,
  ConfigFooter,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSidebar,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
} from "./SettingsUi";

const inputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: 34,
  padding: "0 9px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
};

const textareaStyle: CSSProperties = {
  ...inputStyle,
  height: 240,
  minHeight: 120,
  maxHeight: "60vh",
  padding: 9,
  overflow: "auto",
  resize: "vertical",
  lineHeight: 1.5,
};

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function sameRows(a: PresetPrompt[], b: PresetPrompt[]): boolean {
  return a.length === b.length && a.every((row, index) => row.id === b[index].id && row.name === b[index].name && row.prompt === b[index].prompt);
}

/**
 * Settings › Preset prompts: a list of the toolbar's quick-send buttons, one
 * per preset (a button name plus the message its click sends). Edits are a
 * draft of the whole list, saved through `/api/preset-prompts`; the panel
 * reports dirty so closing with unsaved edits asks, and `onSaved` lets the
 * toolbar reload its buttons without a page reload.
 */
export function PresetPromptsConfig({
  embedded = false,
  onClose,
  onDirtyChange,
  onSaved,
}: {
  embedded?: boolean;
  onClose?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: () => void;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<PresetPrompt[]>([]);
  const [saved, setSaved] = useState<PresetPrompt[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/preset-prompts");
        const data = await readJsonOrThrow<{ prompts: PresetPrompt[] }>(response);
        if (cancelled) return;
        setRows(data.prompts);
        setSaved(data.prompts);
        setSelectedId(data.prompts[0]?.id ?? null);
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty = useMemo(() => !sameRows(rows, saved), [rows, saved]);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (!savedOk) return;
    const timer = window.setTimeout(() => setSavedOk(false), 2000);
    return () => window.clearTimeout(timer);
  }, [savedOk]);

  const selected = useMemo(() => rows.find((row) => row.id === selectedId) ?? null, [rows, selectedId]);

  // Rows left half filled: the server drops empty pairs, never a name without
  // its prompt, so saving waits until both sides are there or both empty.
  const filled = useMemo(() => rows.filter((row) => row.name.trim() || row.prompt.trim()), [rows]);
  const incomplete = useMemo(() => filled.some((row) => !row.name.trim() || !row.prompt.trim()), [filled]);

  const touch = () => {
    setError(null);
    setSavedOk(false);
  };

  const update = (key: "name" | "prompt", value: string) => {
    if (!selectedId) return;
    touch();
    setRows((current) => current.map((row) => (row.id === selectedId ? { ...row, [key]: value } : row)));
  };

  const addRow = () => {
    touch();
    const row: PresetPrompt = { id: newId(), name: "", prompt: "" };
    setRows((current) => [...current, row]);
    setSelectedId(row.id);
  };

  const removeSelected = () => {
    if (!selectedId) return;
    touch();
    const index = rows.findIndex((row) => row.id === selectedId);
    setRows((current) => current.filter((row) => row.id !== selectedId));
    const next = rows[index + 1] ?? rows[index - 1] ?? null;
    setSelectedId(next?.id ?? null);
  };

  const save = async () => {
    if (incomplete) {
      setError(t("settings.promptsInvalid"));
      return;
    }
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const response = await fetch("/api/preset-prompts", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompts: filled }),
      });
      const data = await readJsonOrThrow<{ prompts: PresetPrompt[] }>(response);
      setRows(data.prompts);
      setSaved(data.prompts);
      setSelectedId((current) => (data.prompts.some((row) => row.id === current) ? current : data.prompts[0]?.id ?? null));
      setSavedOk(true);
      onSaved?.();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const status = error
    ? <span role="alert" style={{ color: "var(--danger)" }}>{error}</span>
    : savedOk
      ? <span role="status" style={{ color: "var(--text-dim)" }}>{t("settings.promptsSaved")}</span>
      : null;

  return (
    <ConfigPanelShell embedded={embedded} title={t("settings.prompts")} onClose={onClose ?? (() => {})}>
      <ConfigSplitView>
        <ConfigSidebar>
          <ConfigSidebarList>
            {loading ? (
              <div style={{ padding: 10, color: "var(--text-dim)", fontSize: 12 }}>{t("i18n.loading")}</div>
            ) : (
              rows.map((row) => (
                <ConfigSidebarItem key={row.id} active={row.id === selectedId} onClick={() => setSelectedId(row.id)}>
                  <ConfigSidebarText className={`is-grow${row.name.trim() ? "" : " is-muted"}`}>
                    {row.name.trim() || t("settings.promptsUntitled")}
                  </ConfigSidebarText>
                </ConfigSidebarItem>
              ))
            )}
          </ConfigSidebarList>
          <ConfigListAction onClick={addRow} disabled={loading || rows.length >= PRESET_PROMPTS_MAX}>
            {t("settings.promptsAdd")}
          </ConfigListAction>
        </ConfigSidebar>

        <ConfigDetail>
          <ConfigDetailStack className="is-fill">
            {loading ? (
              <ConfigEmptyState>{t("i18n.loading")}</ConfigEmptyState>
            ) : selected ? (
              <ConfigDetailStack>
                <ConfigDetailHeader>
                  <ConfigDetailHeaderInfo>
                    <span style={{ color: "var(--text-dim)", fontSize: 11, lineHeight: 1.5 }}>{t("settings.promptsDescription")}</span>
                  </ConfigDetailHeaderInfo>
                  <ConfigDetailActions>
                    <ConfigButton variant="danger" size="small" onClick={removeSelected} disabled={saving}>
                      {t("settings.promptsRemove")}
                    </ConfigButton>
                  </ConfigDetailActions>
                </ConfigDetailHeader>
                <ConfigField label={t("settings.promptsButtonName")}>
                  <input
                    aria-label={t("settings.promptsButtonName")}
                    value={selected.name}
                    maxLength={PRESET_PROMPT_NAME_MAX}
                    disabled={saving}
                    placeholder={t("settings.promptsButtonName")}
                    onChange={(event) => update("name", event.target.value)}
                    style={inputStyle}
                  />
                </ConfigField>
                <ConfigField label={t("settings.promptsPrompt")}>
                  <textarea
                    className="agents-system-prompt"
                    aria-label={t("settings.promptsPrompt")}
                    value={selected.prompt}
                    maxLength={PRESET_PROMPT_TEXT_MAX}
                    disabled={saving}
                    placeholder={t("settings.promptsPrompt")}
                    spellCheck={false}
                    onChange={(event) => update("prompt", event.target.value)}
                    style={textareaStyle}
                  />
                </ConfigField>
              </ConfigDetailStack>
            ) : (
              <ConfigEmptyState>{t("settings.promptsEmpty")}</ConfigEmptyState>
            )}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>
      <ConfigFooter status={status}>
        <ConfigButton variant="primary" onClick={() => void save()} disabled={!dirty || saving || incomplete}>
          {saving ? t("settings.promptsSaving") : t("settings.promptsSave")}
        </ConfigButton>
      </ConfigFooter>
    </ConfigPanelShell>
  );
}
