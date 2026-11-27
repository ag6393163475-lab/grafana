import { ActionImpl } from 'kbar';

import {
  type CommandPaletteSearchProvider,
  type CommandPaletteSearchResult,
  type PluginExtensionFunction,
  PluginExtensionTypes,
} from '@grafana/data';

import { SECTION_EXTENSION_SEARCH, SEARCH_RESULTS_PRIORITY } from '../values';

import { type ExtensionSearchSection, searchExtensionProviders } from './extensionSearch';

function provider(
  pluginId: string,
  fn: CommandPaletteSearchProvider,
  title = `${pluginId} results`
): PluginExtensionFunction<CommandPaletteSearchProvider> {
  return {
    id: `${pluginId}/${title}`,
    type: PluginExtensionTypes.function,
    title,
    description: '',
    pluginId,
    fn,
  };
}

function results(count: number): CommandPaletteSearchResult[] {
  return Array.from({ length: count }, (_, i) => ({ id: `r${i}`, title: `Result ${i}` }));
}

async function run(providers: Array<PluginExtensionFunction<CommandPaletteSearchProvider>>, signal?: AbortSignal) {
  const sections: ExtensionSearchSection[] = [];
  await searchExtensionProviders(providers, 'query', signal ?? new AbortController().signal, (s) => sections.push(s));
  return sections;
}

describe('searchExtensionProviders', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    consoleError.mockRestore();
  });

  it('passes the query and an abort signal to the provider', async () => {
    const fn = jest.fn().mockResolvedValue([]);

    await run([provider('plugin-a', fn)]);

    expect(fn).toHaveBeenCalledWith({ searchQuery: 'query', signal: expect.any(AbortSignal) });
  });

  it('keeps only the first five results of a provider', async () => {
    const sections = await run([provider('plugin-a', async () => results(8))]);

    expect(sections[0].actions.map((a) => a.name)).toEqual([
      'Result 0',
      'Result 1',
      'Result 2',
      'Result 3',
      'Result 4',
    ]);
  });

  it('drops results without a non-empty string id and title', async () => {
    const invalid = [
      { id: '', title: 'Empty id' },
      { id: 'no-title' },
      { id: 'empty-title', title: '' },
      { id: 42, title: 'Numeric id' },
      null,
      'a string',
    ];
    const valid = { id: 'ok', title: 'Valid' };
    // @ts-expect-error the provider contract is only enforced at runtime for third-party plugins
    const fn: CommandPaletteSearchProvider = async () => [...invalid, valid];

    const sections = await run([provider('plugin-a', fn)]);

    expect(sections[0].actions.map((a) => a.id)).toEqual(['extension-search/plugin-a/ok']);
  });

  it('maps a result with onSelect to an action that performs it', async () => {
    const onSelect = jest.fn();
    const fn: CommandPaletteSearchProvider = async () => [
      { id: 'r1', title: 'Title', description: 'Details', path: '/ignored', onSelect },
    ];

    const [section] = await run([provider('plugin-a', fn, 'Plugin A')]);
    const [action] = section.actions;
    action.perform?.(new ActionImpl(action, { store: {} }));

    expect(action).toEqual({
      id: 'extension-search/plugin-a/r1',
      name: 'Title',
      subtitle: 'Details',
      section: 'Plugin A',
      sectionId: SECTION_EXTENSION_SEARCH,
      priority: SEARCH_RESULTS_PRIORITY,
      perform: expect.any(Function),
      url: '/ignored',
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('maps a path-only result to a url action without perform', async () => {
    const fn: CommandPaletteSearchProvider = async () => [{ id: 'r1', title: 'Title', path: '/a/plugin-a/page' }];

    const [section] = await run([provider('plugin-a', fn)]);

    expect(section.actions[0].url).toBe('/a/plugin-a/page');
    expect(section.actions[0].perform).toBeUndefined();
  });

  it('reports the section title and id of the extension with its actions', async () => {
    const [section] = await run([provider('plugin-a', async () => results(1), 'Plugin A items')]);

    expect(section).toMatchObject({ id: 'plugin-a/Plugin A items', title: 'Plugin A items' });
    expect(section.actions).toHaveLength(1);
  });

  it('still returns results of other providers when one throws synchronously', async () => {
    const throwing: CommandPaletteSearchProvider = () => {
      throw new Error('boom');
    };

    const sections = await run([provider('broken', throwing), provider('plugin-b', async () => results(1))]);

    expect(sections.find((s) => s.id.startsWith('plugin-b'))?.actions).toHaveLength(1);
    expect(sections.find((s) => s.id.startsWith('broken'))?.actions).toEqual([]);
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('broken'), expect.any(Error));
  });

  it('still returns results of other providers when one rejects', async () => {
    const rejecting: CommandPaletteSearchProvider = () => Promise.reject(new Error('nope'));

    const sections = await run([provider('broken', rejecting), provider('plugin-b', async () => results(2))]);

    expect(sections.find((s) => s.id.startsWith('plugin-b'))?.actions).toHaveLength(2);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it('logs a non-array return value tagged with the plugin id', async () => {
    // @ts-expect-error the provider contract is only enforced at runtime for third-party plugins
    const fn: CommandPaletteSearchProvider = async () => ({ items: [] });

    const [section] = await run([provider('plugin-a', fn)]);

    expect(section.actions).toEqual([]);
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('plugin-a'));
  });

  it('does not log an AbortError', async () => {
    const aborting: CommandPaletteSearchProvider = () => Promise.reject(new DOMException('aborted', 'AbortError'));

    const [section] = await run([provider('plugin-a', aborting)]);

    expect(section.actions).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('discards a provider that does not settle within three seconds and aborts its signal', async () => {
    jest.useFakeTimers();
    let providerSignal: AbortSignal | undefined;
    const hanging: CommandPaletteSearchProvider = ({ signal }) => {
      providerSignal = signal;
      return new Promise(() => {});
    };
    const sections: ExtensionSearchSection[] = [];

    const done = searchExtensionProviders(
      [provider('slow', hanging), provider('plugin-b', async () => results(1))],
      'query',
      new AbortController().signal,
      (s) => sections.push(s)
    );
    await jest.advanceTimersByTimeAsync(2999);
    expect(sections.map((s) => s.id)).toEqual(['plugin-b/plugin-b results']);
    await jest.advanceTimersByTimeAsync(1);
    await done;

    expect(sections.find((s) => s.id.startsWith('slow'))?.actions).toEqual([]);
    expect(providerSignal?.aborted).toBe(true);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('aborts the provider signal when the parent signal aborts', async () => {
    const parent = new AbortController();
    let providerSignal: AbortSignal | undefined;
    const hanging: CommandPaletteSearchProvider = ({ signal }) => {
      providerSignal = signal;
      return new Promise(() => {});
    };

    const done = searchExtensionProviders([provider('slow', hanging)], 'query', parent.signal, () => {});
    parent.abort();
    await done;

    expect(providerSignal?.aborted).toBe(true);
    expect(consoleError).not.toHaveBeenCalled();
  });
});
