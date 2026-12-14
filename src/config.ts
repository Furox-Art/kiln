import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ParseOptions } from './parse.ts';
import type { Plugin } from './plugin.ts';

export interface Config {
  input: string;
  output: string;
  plugins?: Plugin[];
  importExtension?: '' | '.js' | '.ts';
  src?: string | false;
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
      if (file) throw new Error(`Config file not found: ${full}`);
      continue;
    }
    const loaded = await import(pathToFileURL(full).href);
    const config = loaded.default ?? loaded;
    if (!config || typeof config !== 'object') throw new Error(`${candidate} must export a config object by default.`);
    return config as Partial<Config>;
  }
  return undefined;
}
