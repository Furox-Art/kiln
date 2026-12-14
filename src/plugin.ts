import { readFileSync } from 'node:fs';
import type { ApiModel } from './ir.ts';

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface PluginContext {
  model: ApiModel;
  plugins: string[];
  importPath: (name: string) => string;
  template: (name: string) => string;
}

export interface Plugin {
  name: string;
  needs?: string[];
  generate: (context: PluginContext) => GeneratedFile[] | Promise<GeneratedFile[]>;
}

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
