import { createContext, useContext } from "react";
import type { RoomView } from "@naru/contracts/naru-agent/v1/room";
import type { useReadingHistory } from "./conversation-reading";
import type { RoomTurn } from "./stream-model";
import type { ConnectionSnapshot, TerminalConnection } from "./terminal-connection";

/** The tabs of a room's work place (AP-D092). */
export type WorkTab = "now" | "doc" | "terminal" | "preview" | "changes";

/** The terminal connection App holds, for a room's terminal tab. */
export interface StreamTerminal {
  readonly connection: TerminalConnection | null;
  readonly connectionStatus: ConnectionSnapshot;
  readonly screenReaderMode: boolean;
}

/** What the stream screen's parts share (시안 D): rooms, turns and where to go. */
export interface StreamScreen {
  readonly rooms: readonly RoomView[];
  readonly turns: ReadonlyMap<string, RoomTurn | null>;
  /** Runs a change on this device once it controls Naru (AP-D005 first layer). */
  readonly guard: (run: () => void) => void;
  readonly takingControl: boolean;
  readonly openStream: (projectId?: string) => void;
  readonly openRoom: (roomId: string, tab?: WorkTab, targetId?: string) => void;
  readonly openBranches: (projectId?: string, workProjectId?: string) => void;
  readonly mapOpen: boolean;
  readonly history: ReturnType<typeof useReadingHistory>;
  readonly openProject: (projectId: string) => void;
  /** The room on screen, if any. */
  readonly currentRoomId: string | null;
  readonly refreshRooms: () => void;
  /** The project a new room opens in, as the person last chose it. */
  readonly newRoomProject: string;
  readonly setNewRoomProject: (projectId: string) => void;
  readonly phone: boolean;
  readonly terminal: StreamTerminal;
  readonly onOpenPane: (paneId: string, projectId: string | null) => void;
  readonly onOpenNext: () => void;
  readonly onLeave: () => void;
}

export const StreamContext = createContext<StreamScreen | null>(null);

export function useStream(): StreamScreen {
  const value = useContext(StreamContext);
  if (value === null) throw new Error("The stream screen's parts need StreamApp.");
  return value;
}
