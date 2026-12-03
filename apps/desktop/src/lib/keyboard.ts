import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * Detects key events handled by an active IME composition session.
 *
 * @param event - React keyboard event emitted by an editable element.
 * @returns Whether the key belongs to IME candidate composition and must not trigger a command.
 */
export function isImeCompositionEvent(event: ReactKeyboardEvent<HTMLElement>): boolean {
  // WebKit can report isComposing=false for the Enter key that confirms an IME candidate.
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}
