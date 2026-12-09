// Light / dark appearance. "auto" follows the phone's own setting.
// The choice is stored on the device and applied to <html data-theme="...">,
// which styles.css reads. "auto" removes the attribute so the
// prefers-color-scheme media query decides.
export type ThemeChoice = 'auto' | 'light' | 'dark';

const KEY = 'okhunt.theme';

export function getTheme(): ThemeChoice {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'auto';
}

export function applyTheme(choice: ThemeChoice = getTheme()) {
  const root = document.documentElement;
  if (choice === 'auto') delete root.dataset.theme;
  else root.dataset.theme = choice;
  // The phone's status bar color follows the theme too.
  const dark = choice === 'dark' || (choice === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#17201b' : '#ffffff');
}

export function setTheme(choice: ThemeChoice) {
  localStorage.setItem(KEY, choice);
  applyTheme(choice);
}

// Keep the status bar right if the phone switches light/dark while open.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());
