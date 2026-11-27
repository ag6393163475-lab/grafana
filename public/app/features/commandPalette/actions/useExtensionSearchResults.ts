import { useEffect, useState } from 'react';

import { type CommandPaletteSearchProvider, PluginExtensionPoints } from '@grafana/data';
import { usePluginFunctions } from '@grafana/runtime';
import { useFlagGrafanaCmdkExtensionSearch } from '@grafana/runtime/internal';

import { type ExtensionSearchSection, searchExtensionProviders } from './extensionSearch';

const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 200;

/**
 * Query-driven search results contributed by app plugins. Each provider's section appears as soon as that
 * provider settles; `isFetching` stays true until all of them have.
 */
export function useExtensionSearchResults({ searchQuery, show }: { searchQuery: string; show: boolean }) {
  const enabled = useFlagGrafanaCmdkExtensionSearch();
  const { functions } = usePluginFunctions<CommandPaletteSearchProvider>({
    extensionPointId: PluginExtensionPoints.CommandPaletteSearch,
    limitPerPlugin: 1,
  });
  const [sections, setSections] = useState<ExtensionSearchSection[]>([]);
  // The search the providers last finished, so fetching is derived instead of set from inside the effect.
  const [settled, setSettled] = useState<{ query: string; functions: typeof functions } | undefined>();

  const query = searchQuery.trim();
  const active = enabled && show && query.length >= MIN_QUERY_LENGTH && functions.length > 0;

  // Drop results when searching stops, so they don't resurface for the next query.
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (!active) {
      setSections([]);
    }
  }

  useEffect(() => {
    if (!active) {
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => {
      const position = (s: ExtensionSearchSection) => functions.findIndex((f) => f.id === s.id);
      searchExtensionProviders(functions, query, controller.signal, (section) => {
        if (!controller.signal.aborted) {
          setSections((previous) =>
            [...previous.filter((s) => s.id !== section.id), section].sort((a, b) => position(a) - position(b))
          );
        }
      }).then(() => {
        if (!controller.signal.aborted) {
          setSettled({ query, functions });
        }
      });
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [active, functions, query]);

  const isFetching = active && (settled?.query !== query || settled.functions !== functions);

  return { extensionSearchSections: sections, isFetchingExtensionSearch: isFetching };
}
