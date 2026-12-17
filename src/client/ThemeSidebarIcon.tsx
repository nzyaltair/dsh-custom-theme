/**
 * Sidebar seat icon for the custom theme panel (`sidebar.panellist`).
 *
 * The shell passes `{ size, active }`; the icon inherits `currentColor` so it
 * follows the host's active/inactive rail styling in both light and dark mode.
 */
export interface ThemeSidebarIconProps {
  size?: number
  active?: boolean
}

export function ThemeSidebarIcon({ size = 20, active = false }: ThemeSidebarIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-active={active ? 'true' : undefined}
    >
      <path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" />
      <circle cx="6.5" cy="12.5" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="7.5" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="13.5" cy="6.5" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="10.5" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  )
}

export default ThemeSidebarIcon
