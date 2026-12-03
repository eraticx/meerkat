interface AppVersionProps {
  readonly includeProductName?: boolean;
}

/**
 * Displays the product version injected from the root package metadata at build time.
 *
 * @param props - Controls whether the product name prefixes the version label.
 * @returns A low-emphasis product version label shared by desktop sidebars.
 */
export function AppVersion({ includeProductName = false }: AppVersionProps) {
  return (
    <p className="text-xs text-sidebar-foreground/50">
      {includeProductName ? "Meerkat " : ""}v{__APP_VERSION__}
    </p>
  );
}
