'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api } from './api';
import type { Conversation, Folder, Label } from './types';

interface LibraryValue {
  folders: Folder[];
  labels: Label[];
  conversations: Conversation[];
  /** The folder the library shows: undefined for everything, null for the top level. */
  folderFilter: string | null | undefined;
  setFolderFilter: (id: string | null | undefined) => void;
  labelFilter: string | null;
  setLabelFilter: (id: string | null) => void;
  refresh: () => Promise<void>;
  refreshChats: () => Promise<void>;
}

const LibraryContext = createContext<LibraryValue | null>(null);

/** Folders, labels and recent chats, shared by the rail and the pages. */
export function LibraryProvider({ children }: { children: ReactNode }) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [labels, setLabels] = useState<Label[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [folderFilter, setFolderFilter] = useState<string | null | undefined>(undefined);
  const [labelFilter, setLabelFilter] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [f, l] = await Promise.all([
      api.get<{ folders: Folder[] }>('/library/folders'),
      api.get<{ labels: Label[] }>('/library/labels'),
    ]);
    setFolders(f.folders.sort((a, b) => a.name.localeCompare(b.name)));
    setLabels(l.labels);
  }, []);

  const refreshChats = useCallback(async () => {
    setConversations(
      (await api.get<{ conversations: Conversation[] }>('/conversations')).conversations,
    );
  }, []);

  useEffect(() => {
    void Promise.resolve()
      .then(refresh)
      .catch(() => undefined);
    void Promise.resolve()
      .then(refreshChats)
      .catch(() => undefined);
  }, [refresh, refreshChats]);

  const value = useMemo(
    () => ({
      folders,
      labels,
      conversations,
      folderFilter,
      setFolderFilter,
      labelFilter,
      setLabelFilter,
      refresh,
      refreshChats,
    }),
    [folders, labels, conversations, folderFilter, labelFilter, refresh, refreshChats],
  );
  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): LibraryValue {
  const value = useContext(LibraryContext);
  if (!value) throw new Error('useLibrary must be used inside LibraryProvider');
  return value;
}

/** A folder's name with its parents, e.g. "Contracts / 2026". */
export function folderPath(folders: Folder[], id: string | null): string {
  const parts: string[] = [];
  let at = id;
  for (let i = 0; at && i < 10; i++) {
    const f = folders.find((x) => x.id === at);
    if (!f) break;
    parts.unshift(f.name);
    at = f.parentId;
  }
  return parts.join(' / ');
}
