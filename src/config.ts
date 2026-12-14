import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ParseOptions } from './parse.ts';
import type { Plugin } from './plugin.ts';

export interface Config {
  /**
   * Path or http(s) URL of an OpenAPI 3.0 or 3.1 document, JSON or YAML.
   */
  input: string;
  /**
   * Directory to write into. Kiln owns every file it writes there.
   */
  output: string;
  /**
   * The generators to run.
   *
   * @defaultValue `[types(), client(), drift()]`
   */
  plugins?: Plugin[];
  /**
   * Extension used in imports between generated files. Use `'.js'` for Node ESM.
   *
   * @defaultValue `''`, which suits bundlers
   */
  importExtension?: '' | '.js' | '.ts';
  /**
   * Directory to search for call sites when a spec change is breaking, or `false` to skip the search.
   *
   * @defaultValue `'.'`
   */
  src?: string | false;
  /**
   * Rename or filter operations and schemas without writing a plugin.
   */
  transform?: ParseOptions;
}

export function defineConfig(config: Config): Config {
  return config;
}

const DEFAULT_FILES = ['kiln.config.ts', 'kiln.config.mjs', 'kiln.config.js'];

export async function loadConfig(cwd: string, file?: string): Promise<Partial<Config> | undefined> {
  for (const candidate of file ? [file] : DEFAULT_FILES) {
    const full = resolve(cwd, candidate);
    if (!existsSync(full)) {
      if (file) {
        throw new Error(`Config file not found: ${full}`);
      }
      continue;
    }
    const loaded = await import(pathToFileURL(full).href);
    const config = loaded.default ?? loaded;
    if (!config || typeof config !== 'object') {
      throw new Error(`${candidate} must export a config object by default.`);
    }
    return config as Partial<Config>;
  }
  return undefined;
}
