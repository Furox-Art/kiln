import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/archivo/wdth-italic.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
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

// The install command, in the package manager the visitor picked. Every copy of it on the page follows.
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

// Tabs, with the arrow keys moving along the list whichever way it runs.
function selectTab(tablist: HTMLElement, index: number, focus = false): void {
  const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')];
  tabs.forEach((tab, i) => {
    const on = i === index;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    const panel = document.getElementById(tab.getAttribute('aria-controls')!);
    if (panel) panel.hidden = !on;
    if (on && focus) tab.focus();
  });
}

for (const tablist of document.querySelectorAll<HTMLElement>('[role="tablist"]')) {
  const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')];
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectTab(tablist, index));
    tab.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      const to =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : step === undefined
              ? -1
              : (index + step + tabs.length) % tabs.length;
      if (to < 0) return;
      event.preventDefault();
      selectTab(tablist, to, true);
    });
  });
}

// The copy button on the examples copies whichever example is showing.
for (const button of document.querySelectorAll<HTMLElement>('[data-copy-panel]')) {
  button.addEventListener('click', () => {
    const code = button.parentElement!.querySelector('[role="tabpanel"]:not([hidden]) pre');
    void copy(button, code?.textContent ?? '');
  });
}

// The generator list on the left follows the generator on screen.
const toolLinks = [...document.querySelectorAll<HTMLAnchorElement>('.tools-nav a')];
if (toolLinks.length > 0 && 'IntersectionObserver' in window) {
  const watch = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        for (const link of toolLinks) {
          if (link.hash === `#${entry.target.id}`) link.setAttribute('aria-current', 'true');
          else link.removeAttribute('aria-current');
        }
      }
    },
    { rootMargin: '-35% 0px -60% 0px' },
  );
  for (const tool of document.querySelectorAll('.tool')) watch.observe(tool);
}

// The scope table starts short.
for (const scope of document.querySelectorAll<HTMLElement>('[data-scope]')) {
  const toggle = scope.querySelector<HTMLElement>('[data-scope-toggle]')!;
  const rows = scope.querySelectorAll('tbody tr:not(.group)').length;
  scope.classList.add('is-short');
  toggle.addEventListener('click', () => {
    const open = scope.classList.toggle('is-short') === false;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Show fewer rows' : `Show all ${rows} rows`;
  });
}

mountDemo(document.querySelector<HTMLElement>('[data-demo]')!);
