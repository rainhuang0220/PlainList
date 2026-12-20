// Dashboard sections start independent read-only loads. Cancellation is normal
// on logout and must not leave an unhandled rejection in the next session.
export function reportLoadError(error: unknown) {
  if (error instanceof Error && error.name === 'AbortError') return;
  console.warn('[PlainList] dashboard section failed to load', error instanceof Error ? error.name : 'unknown');
}
