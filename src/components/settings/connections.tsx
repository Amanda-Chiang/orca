"use client";

import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ConnectionStatus as CanvasStatus } from "@/lib/server/canvas";
import type { ConnectorLink } from "@/lib/server/connector/links";
import type { GoogleStatus } from "@/lib/server/google";
import type { NotionStatus } from "@/lib/server/notion";

/** What `GET /api/connections` answers: every tile's status in one request. */
export interface Connections {
  connector: { links: ConnectorLink[] };
  canvas: CanvasStatus;
  google: GoogleStatus;
  notion: NotionStatus;
  calendarFeed: { connected: boolean };
}

type Key = keyof Connections;
type Update<K extends Key> = Connections[K] | ((current: Connections[K]) => Connections[K]);

interface Store {
  data: Connections | null;
  failed: boolean;
  set: <K extends Key>(key: K, next: Update<K>) => void;
}

const ConnectionsContext = createContext<Store | null>(null);

/**
 * Loads Settings → Connections' statuses once, when Settings opens (2026-12-13: five requests, each with its
 * own sign-in check, made the tab slow), so they're usually in before the tab is. Held for as long as Settings
 * stays open: switching sections and back shows them at once, and a tile's connect or disconnect updates them
 * here. Leaving Settings drops them, so the next visit reads fresh ones.
 */
export function ConnectionsProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Connections | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const res = await fetch("/api/connections", { cache: "no-store" }).catch(() => null);
      if (!live) return;
      if (!res?.ok) return setFailed(true);
      const body = (await res.json().catch(() => null)) as Connections | null;
      if (!live) return;
      if (!body) return setFailed(true);
      setData(body);
    })();
    return () => {
      live = false;
    };
  }, []);

  const set = useCallback(<K extends Key>(key: K, next: Update<K>) => {
    setData((all) => {
      if (!all) return all;
      const value = typeof next === "function" ? (next as (current: Connections[K]) => Connections[K])(all[key]) : next;
      return { ...all, [key]: value };
    });
  }, []);

  const store = useMemo(() => ({ data, failed, set }), [data, failed, set]);
  return <ConnectionsContext.Provider value={store}>{children}</ConnectionsContext.Provider>;
}

/**
 * One tile's status: null while loading (and for good if the read failed: `failed` says so), and a setter for
 * what a connect or disconnect changed.
 */
export function useConnection<K extends Key>(key: K): { status: Connections[K] | null; failed: boolean; setStatus: (next: Update<K>) => void } {
  const store = useContext(ConnectionsContext);
  if (!store) throw new Error("useConnection needs a ConnectionsProvider (Settings).");
  const { data, failed, set } = store;
  const setStatus = useCallback((next: Update<K>) => set(key, next), [set, key]);
  return { status: data ? data[key] : null, failed, setStatus };
}
