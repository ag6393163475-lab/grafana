import {
  type CommandPaletteSearchProvider,
  type CommandPaletteSearchResult,
  type PluginExtensionFunction,
} from '@grafana/data';

import { type CommandPaletteAction } from '../types';
import { SEARCH_RESULTS_PRIORITY, SECTION_EXTENSION_SEARCH } from '../values';

const MAX_RESULTS_PER_PROVIDER = 5;
const PROVIDER_TIMEOUT_MS = 3000;

type SearchExtension = PluginExtensionFunction<CommandPaletteSearchProvider>;

export interface ExtensionSearchSection {
  id: string;
  title: string;
  actions: CommandPaletteAction[];
}

/**
 * Runs every provider and calls `onSection` as each one settles, with no actions when it failed or timed out.
 * One failing provider never affects the others.
 */
export async function searchExtensionProviders(
  providers: SearchExtension[],
  searchQuery: string,
  signal: AbortSignal,
  onSection: (section: ExtensionSearchSection) => void
): Promise<void> {
  await Promise.allSettled(
    providers.map(async (extension) => {
      const actions = await runProvider(extension, searchQuery, signal);
      onSection({ id: extension.id, title: extension.title, actions });
    })
  );
}

async function runProvider(
  extension: SearchExtension,
  searchQuery: string,
  parentSignal: AbortSignal
): Promise<CommandPaletteAction[]> {
  if (parentSignal.aborted) {
    return [];
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  parentSignal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, PROVIDER_TIMEOUT_MS);

  // The race lets a provider that ignores its signal still be discarded on timeout or abort.
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
      once: true,
    });
  });

  try {
    const found: unknown = await Promise.race([extension.fn({ searchQuery, signal: controller.signal }), aborted]);
    if (!Array.isArray(found)) {
      console.error(`Command palette search provider of plugin "${extension.pluginId}" did not return an array`);
      return [];
    }
    return found
      .filter(isValidResult)
      .slice(0, MAX_RESULTS_PER_PROVIDER)
      .map((result) => toAction(extension, result));
  } catch (error) {
    if (!isAbortError(error)) {
      console.error(`Command palette search provider of plugin "${extension.pluginId}" failed`, error);
    }
    return [];
  } finally {
    clearTimeout(timeout);
    parentSignal.removeEventListener('abort', abort);
  }
}

function toAction(extension: SearchExtension, result: CommandPaletteSearchResult): CommandPaletteAction {
  return {
    id: `extension-search/${extension.pluginId}/${result.id}`,
    name: result.title,
    subtitle: result.description,
    section: extension.title,
    sectionId: SECTION_EXTENSION_SEARCH,
    priority: SEARCH_RESULTS_PRIORITY,
    // An action with perform has its URL navigation blocked, so only set it when there is a handler.
    perform: result.onSelect ? () => result.onSelect?.() : undefined,
    url: result.path,
  };
}

function isValidResult(value: unknown): value is CommandPaletteSearchResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    value.id !== '' &&
    'title' in value &&
    typeof value.title === 'string' &&
    value.title !== ''
  );
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}
