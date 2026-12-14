import { readFileSync } from 'node:fs';
import type { ApiModel } from './ir.ts';

export interface GeneratedFile {
  /** Path relative to the output directory. */
  path: string;
  content: string;
}

export interface PluginContext {
  model: ApiModel;
  /** Names of every plugin in this run, so one generator can tell whether another will use its output. */
  plugins: string[];
  /** Import specifier for a sibling generated file, for example `importPath('types')`. */
  importPath: (name: string) => string;
  /** Reads one of kiln's runtime templates, with its imports rewritten for the output. */
  template: (name: string) => string;
}

/** A generator is a function from the model to files. It never touches the disk. */
export interface Plugin {
  name: string;
  /** Names of the plugins whose output this one imports. A run without them fails before anything is written. */
  needs?: string[];
  generate: (context: PluginContext) => GeneratedFile[] | Promise<GeneratedFile[]>;
}

/** Throws when a plugin's `needs` are not all in the run, naming every one that is missing. */
export function checkNeeds(plugins: Plugin[]): void {
  const names = new Set(plugins.map((plugin) => plugin.name));
  const problems = plugins.flatMap((plugin) => {
    const missing = (plugin.needs ?? []).filter((name) => !names.has(name));
    if (!missing.length) return [];
    const list = missing.map((name) => `"${name}"`).join(', ');
    return [`Plugin "${plugin.name}" needs ${list}. Add ${missing.length === 1 ? 'it' : 'them'} to the plugins.`];
  });
  if (problems.length) throw new Error(problems.join('\n'));
}

export function createContext(model: ApiModel, importExtension: string, plugins: string[] = []): PluginContext {
  return {
    model,
    plugins,
    importPath: (name) => `./${name}${importExtension}`,
    template: (name) =>
      readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8').replace(
        /(from\s+')(\.\/[\w-]+)\.ts(')/g,
        `$1$2${importExtension}$3`,
      ),
  };
}
