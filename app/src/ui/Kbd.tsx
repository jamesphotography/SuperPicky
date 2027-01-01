/** Keyboard shortcut hint, e.g. <Kbd>G</Kbd>. */
export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm border border-border-color bg-bg-primary px-1 font-sans text-2xs font-medium text-text-tertiary">
      {children}
    </kbd>
  );
}
