import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { RoomView, Talk } from "@naru/contracts/naru-agent/v1/room";
import { currentAppBasePath } from "./app-base-path";
import { browserStorage } from "./next-choice";
import { useAgentApp } from "./agent-context";
import { bookmark, incoming, joinTalk, parseBookmark, type Bookmark } from "./catch-up";
import { useStream } from "./stream-context";

export function useReadingHistory() {
  const prefix = "naru.stream.read.v1:" + currentAppBasePath() + ":";
  const [memory, setMemory] = useState<ReadonlyMap<string, Bookmark>>(new Map());
  const read = useCallback(
    (id: string): Bookmark | null => {
      const saved = memory.get(id);
      if (saved) return saved;
      try {
        return parseBookmark(browserStorage()?.getItem(prefix + id) ?? null);
      } catch {
        return null;
      }
    },
    [memory, prefix],
  );
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.key?.startsWith(prefix)) return;
      const id = e.key.slice(prefix.length);
      const value = parseBookmark(e.newValue);
      setMemory((old) => {
        const next = new Map(old);
        if (value) next.set(id, value);
        else next.delete(id);
        return next;
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [prefix]);
  const save = useCallback(
    (id: string, value: Bookmark) => {
      try {
        const storage = browserStorage();
        const prev = parseBookmark(storage?.getItem(prefix + id) ?? null);
        if (prev && prev.at > value.at) return;
        storage?.setItem(prefix + id, JSON.stringify(value));
      } catch {
        /* Keep a per-tab position even when storage is disabled. */
      }
      setMemory((old) => new Map(old).set(id, value));
    },
    [prefix],
  );
  return useMemo(() => ({ read, save }), [read, save]);
}

/** Query only for a saved position older than the live window. Each later page is explicit. */
export function useTalkWindow(id: string, tail: readonly Talk[], earlier: boolean, ready: boolean) {
  const { api } = useAgentApp();
  const { history } = useStream();
  const saved = history.read(id);
  const [older, setOlder] = useState<readonly Talk[]>([]);
  const [request, setRequest] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const lost =
    ready &&
    earlier &&
    !!saved?.id &&
    !!tail.length &&
    saved.at <= tail[0]!.createdAt &&
    !tail.some((t) => t.id === saved.id);
  const start = lost && !older.length && !failed ? saved.id : null;
  const cursor = request ?? start;
  useEffect(() => {
    if (!cursor) return;
    let live = true;
    const scope = id.startsWith("place:") ? { projectId: id.slice(6) } : { roomId: id };
    void api.conversationFrom(cursor, scope).then(
      ({ talk }) => {
        if (!live) return;
        if (talk[0]?.id !== cursor || talk.length < 2) {
          setFailed(true);
        } else {
          setFailed(false);
          setOlder((prev) => [...prev.slice(0, -1), ...talk]);
        }
        setRequest(null);
      },
      () => {
        if (live) {
          setFailed(true);
          setRequest(null);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [api, id, cursor]);
  const { talk, gap } = useMemo(() => joinTalk(older, tail), [older, tail]);
  const missing = gap || (failed && lost);
  return {
    talk,
    gap: missing,
    gapIndex: missing ? older.length : null,
    gapAt: tail[0]?.createdAt,
    waiting: !!cursor,
    failed,
    initial: !!cursor && older.length === 0,
    load: () => setRequest(older.at(-1)?.id ?? saved?.id ?? null),
  };
}

function subscribe(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  window.addEventListener("blur", notify);
  window.addEventListener("focus", notify);
  return () => {
    document.removeEventListener("visibilitychange", notify);
    window.removeEventListener("blur", notify);
    window.removeEventListener("focus", notify);
  };
}
const foreground = () => !document.hidden && document.hasFocus();
const bottom = (element: HTMLElement) =>
  element.scrollHeight - element.scrollTop - element.clientHeight < 12;

/** Freeze the divider for one visit. The list preview must never advance a room's real position. */
export function useConversationReading(
  id: string,
  page: ReturnType<typeof useTalkWindow>,
  ready: boolean,
  now: number,
  view?: RoomView,
) {
  const { talk, gapIndex } = page;
  const { history, mapOpen } = useStream();
  const visible = useSyncExternalStore(subscribe, foreground);
  const active = ready && !page.initial && visible && !mapOpen;
  const list = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const saved = history.read(id);
  const [visit, setVisit] = useState<{
    mark: Bookmark | null;
    active: boolean;
    start: boolean;
    at: number;
  }>({ mark: saved, active: false, start: false, at: now });
  if (visit.active !== active) {
    setVisit(
      active && following
        ? { active, mark: saved, start: incoming(talk, saved, now).length > 0, at: now }
        : { ...visit, active },
    );
  }
  const baseline = visit.start ? visit.mark : saved;
  const unread = incoming(talk, baseline, visit.at);
  // A failed page or a gap full of system notes can precede the first visible reply.
  // In that case land on the retry/continuation, and never auto-read past it.
  const gap = gapIndex !== null && talk.findIndex((t) => t.id === saved?.id) < gapIndex;
  const missingStart = gap && (!unread.length || talk.indexOf(unread[0]!) >= gapIndex);
  const first = !missingStart && (visit.start || !following) ? unread[0]?.id : undefined;
  const jump = (element: HTMLElement | null, focus = true) => {
    const node = list.current;
    if (!node) return;
    if (element) {
      node.scrollTop += element.getBoundingClientRect().top - node.getBoundingClientRect().top - 8;
      if (focus) element.focus({ preventScroll: true });
    } else {
      node.scrollTop = node.scrollHeight;
      if (focus) node.focus({ preventScroll: true });
    }
    setFollowing(bottom(node));
  };
  const encoded = JSON.stringify(bookmark(talk, view));
  const tail = [
    talk.at(-1)?.id,
    view?.handoffs
      .filter((h) => h.status === "open")
      .map((h) => h.updatedAt ?? h.id)
      .join(),
  ].join(":");
  const positioned = useRef(false);
  const wasMissing = useRef(false);
  const scrollStart = useRef(0);
  const progressTimer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const node = list.current;
    if (!active) {
      positioned.current = false;
      return;
    }
    if (!node) return;
    const resumed = wasMissing.current && !missingStart;
    if (((!positioned.current && following) || resumed) && marker.current)
      jump(marker.current, false);
    else if (following) node.scrollTop = node.scrollHeight;
    if (!positioned.current || resumed) scrollStart.current = node.scrollTop;
    positioned.current = true;
    wasMissing.current = missingStart;
  }, [active, following, tail, encoded, missingStart]);
  const last = JSON.stringify(saved);
  const { save } = history;
  useEffect(() => {
    if (!active || gap || !following || last === encoded) return;
    const timer = window.setTimeout(() => {
      const node = list.current;
      if (!node || !foreground() || !node.clientHeight || !bottom(node) || node.closest("[inert]"))
        return;
      const value = parseBookmark(encoded);
      if (value) save(id, value);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [active, gap, following, encoded, last, save, id]);

  // A pause partway down a long conversation advances only to a fully displayed incoming line.
  // Mounting, reading a summary, resizing, and scrolling back to older messages do not skip ahead.
  useEffect(
    () => () => window.clearTimeout(progressTimer.current),
    [active, encoded, id, gapIndex],
  );
  const onScroll = () => {
    const node = list.current;
    if (!active || !node) return;
    const atEnd = bottom(node);
    setFollowing(atEnd);
    window.clearTimeout(progressTimer.current);
    if (atEnd || node.scrollTop <= scrollStart.current + 30) return;
    progressTimer.current = window.setTimeout(() => {
      if (!foreground() || list.current !== node || node.closest("[inert]") || !node.clientHeight)
        return;
      const { top, bottom: edge } = node.getBoundingClientRect();
      const rows = Array.from(node.querySelectorAll<HTMLElement>("[data-read-talk]"));
      const seen = rows.findLast((el) => {
        const rect = el.getBoundingClientRect();
        return rect.bottom <= edge && rect.bottom > top;
      })?.dataset.readTalk;
      if (!seen) return;
      const current = history.read(id);
      const index = talk.findIndex((t) => t.id === seen);
      if (gap && index >= gapIndex) return;
      if (index < 0 || index <= talk.findIndex((t) => t.id === current?.id)) return;
      const item = talk[index]!;
      if (item.createdAt < (current?.at ?? "")) return;
      save(id, { ...bookmark(talk, view), id: item.id, at: item.createdAt });
    }, 800);
  };
  return {
    list,
    marker,
    missingStart,
    first,
    baseline,
    visitAt: visit.at,
    unread,
    following,
    jumpLatest: () => {
      if (active) {
        const value = bookmark(talk, view);
        save(id, value);
        setVisit({ active, mark: value, start: false, at: now });
      }
      jump(null);
    },
    jumpFirst: () => jump(marker.current),
    onScroll,
  };
}
