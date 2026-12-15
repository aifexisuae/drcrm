/** The looks a person can choose under My settings → Appearance. To add a look: add it here, then add its CSS block `.shell[data-theme="<id>"]` in globals.css. The database accepts any id of this shape, so no migration is needed. */
export type ThemeId = 'classic' | 'workspace'
export type Theme = { id: ThemeId; label: string; blurb: string; swatch: { side: string; accent: string; page: string; ink: string } }

export const DEFAULT_THEME: ThemeId = 'classic'

export const THEMES: Theme[] = [
  { id: 'classic', label: 'Classic', blurb: 'The current look: dark indigo menu with coloured icons.', swatch: { side: '#1e1b4b', accent: '#818cf8', page: '#f4f6fb', ink: '#fff' } },
  { id: 'workspace', label: 'Workspace', blurb: 'Light and airy: white menu, quiet icons, clean cards and a dark action button.', swatch: { side: '#ffffff', accent: '#0f172a', page: '#fafbfe', ink: '#0f172a' } },
]

export const isTheme = (v: unknown): v is ThemeId => typeof v === 'string' && THEMES.some(t => t.id === v)
/** Any stored value that is not a known look (removed, mistyped, from a newer version) falls back to the default. */
export const themeOf = (v: unknown): ThemeId => (isTheme(v) ? v : DEFAULT_THEME)
