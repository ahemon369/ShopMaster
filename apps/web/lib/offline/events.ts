/** Fired after any outbox mutation so the shell badge + POS panel refresh. */
export const OUTBOX_CHANGED_EVENT = 'shopmaster:outbox-changed';

export function notifyOutboxChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OUTBOX_CHANGED_EVENT));
  }
}
