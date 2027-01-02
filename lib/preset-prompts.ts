/**
 * Preset prompts: the toolbar's quick-send buttons (Settings › Preset prompts).
 * Each preset is a button name plus the message a click sends in the current
 * chat. Pure shape and validation here; the route (`app/api/preset-prompts/`)
 * does the settings.json read and write, and this module is safe to import
 * from client components.
 */

export interface PresetPrompt {
  /** Stable identity, set by the client when it adds a row and kept on save. */
  id: string;
  /** The button's label in the top bar. */
  name: string;
  /** The message a click sends. */
  prompt: string;
}

/** The toolbar stays readable; more presets than this are refused. */
export const PRESET_PROMPTS_MAX = 12;
export const PRESET_PROMPT_NAME_MAX = 60;
export const PRESET_PROMPT_TEXT_MAX = 20000;

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Reads the saved presets out of the global settings; a missing or malformed
 * `presetPrompts` key reads as none, so a hand-edited file never breaks the
 * page. Entries without an id get a deterministic one.
 */
export function readPresetPrompts(settings: Record<string, unknown>): PresetPrompt[] {
  const value = settings.presetPrompts;
  if (value === undefined || !Array.isArray(value)) return [];
  const prompts: PresetPrompt[] = [];
  for (const [index, item] of value.slice(0, PRESET_PROMPTS_MAX).entries()) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (!nonEmpty(record.name) || !nonEmpty(record.prompt)) continue;
    prompts.push({
      id: typeof record.id === "string" && record.id ? record.id : `preset-${index}`,
      name: record.name.trim().slice(0, PRESET_PROMPT_NAME_MAX),
      prompt: record.prompt.slice(0, PRESET_PROMPT_TEXT_MAX),
    });
  }
  return prompts;
}

/**
 * Validates a PUT body's `prompts` list; null when it is not one. Names are
 * trimmed, prompts are kept as typed. Ids must be non-empty strings, unique
 * within the list (the client generates them, so a save never renames rows).
 */
export function normalizePresetPromptList(value: unknown): PresetPrompt[] | null {
  if (!Array.isArray(value) || value.length > PRESET_PROMPTS_MAX) return null;
  const prompts: PresetPrompt[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id || ids.has(record.id)) return null;
    if (!nonEmpty(record.name) || !nonEmpty(record.prompt)) return null;
    const name = record.name.trim();
    if (name.length > PRESET_PROMPT_NAME_MAX || record.prompt.length > PRESET_PROMPT_TEXT_MAX) return null;
    ids.add(record.id);
    prompts.push({ id: record.id, name, prompt: record.prompt });
  }
  return prompts;
}
