"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TodoRequest, TodoStateResponse, TodoGroup } from "@/lib/todos-shared";

/**
 * The todo list as the panel shows it: one fetch of the whole store, filtered
 * where the panel needs it, and every change a POST that answers with the
 * state after it (the writes are local and fast, so the panel stays simple:
 * no optimistic copies to reconcile, one source of truth per response).
 */
export function useTodos() {
  const [groups, setGroups] = useState<TodoGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The request id the response of may still land: only the newest reload or
  // mutation may set the state, or a slow earlier answer would roll the list back.
  const latestRef = useRef(0);

  const reload = useCallback(async () => {
    const id = ++latestRef.current;
    try {
      const response = await fetch("/api/todos", { cache: "no-store" });
      const body = (await response.json()) as TodoStateResponse;
      if (id === latestRef.current) setGroups(Array.isArray(body.groups) ? body.groups : []);
    } catch {
      if (id === latestRef.current) setError("network");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const mutate = useCallback(async (request: TodoRequest): Promise<boolean> => {
    const id = ++latestRef.current;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const body = (await response.json()) as TodoStateResponse & { error?: string };
      if (id !== latestRef.current) return false;
      if (!response.ok) {
        setError(body.error ?? "error");
        return false;
      }
      setGroups(Array.isArray(body.groups) ? body.groups : []);
      return true;
    } catch {
      if (id === latestRef.current) setError("network");
      return false;
    } finally {
      if (id === latestRef.current) setBusy(false);
    }
  }, []);

  return { groups, error, busy, reload, mutate };
}
