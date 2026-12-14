import '@fontsource-variable/inter';
import '@fontsource-variable/geist-mono';
import './style.css';

import pkg from '../../package.json';
import { mountDemo } from './demo.ts';
import { highlight, type Lang } from './highlight.ts';

for (const block of document.querySelectorAll<HTMLElement>('pre[data-lang]')) {
  block.innerHTML = highlight(block.textContent ?? '', block.dataset.lang as Lang);
}

for (const slot of document.querySelectorAll('[data-version]')) slot.textContent = pkg.version;
for (const slot of document.querySelectorAll('[data-version-v]')) slot.textContent = `v${pkg.version}`;

/** Copies text, then shows the tick on the button for a moment. */
async function copy(button: HTMLElement, text: string): Promise<void> {
  const label = button.getAttribute('aria-label') ?? '';
  let done = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    done = false;
  }
  button.classList.toggle('is-copied', done);
  button.setAttribute('aria-label', done ? 'Copied' : 'Not copied');
  setTimeout(() => {
    button.classList.remove('is-copied');
    button.setAttribute('aria-label', label);
  }, 1600);
}

/** The install command, in the package manager the visitor picked. Every copy of it on the page follows. */
const commands: Record<string, string> = {
  npm: 'npm i -D @dan.farr/kiln',
  pnpm: 'pnpm add -D @dan.farr/kiln',
  yarn: 'yarn add -D @dan.farr/kiln',
  bun: 'bun add -d @dan.farr/kiln',
};
let command = commands.npm!;

for (const button of document.querySelectorAll<HTMLElement>('[data-pm]')) {
  button.addEventListener('click', () => {
    const picked = button.dataset.pm!;
    command = commands[picked]!;
    for (const slot of document.querySelectorAll('[data-cmd]')) slot.textContent = command;
    for (const other of document.querySelectorAll<HTMLElement>('[data-pm]')) {
      other.setAttribute('aria-pressed', String(other.dataset.pm === picked));
    }
  });
}

for (const button of document.querySelectorAll<HTMLElement>('[data-copy-cmd]')) {
  button.addEventListener('click', () => void copy(button, command));
}

mountDemo(document.querySelector<HTMLElement>('[data-demo]')!);
