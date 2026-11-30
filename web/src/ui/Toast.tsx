// Transient status toast (TD-38): 6 s auto-dismiss, reset on new message, cleaned up on
// unmount, with an optional action button (Undo, Back to replay, Follow again).

import { Show, createSignal, onCleanup } from "solid-js";
import { cx } from "./cx";

export const TOAST_MS = 6000;

/** A toast's action button; `live` false hides it (e.g. its undo step is no longer the newest). */
export interface ToastAction {
  label: string;
  run: () => void;
  live?: () => boolean;
  testid?: string;
}

export interface ToastMessage {
  text: string;
  action?: ToastAction;
}

export interface ToastController {
  /** Reactive current toast message, or `undefined` when none is shown. */
  current: () => ToastMessage | undefined;
  /** Show a message (with optional action), resetting the auto-dismiss timer. */
  show: (text: string, action?: ToastAction) => void;
  /** Dismiss immediately and cancel any pending auto-dismiss timer. */
  clear: () => void;
}

export function createToast(durationMs = TOAST_MS): ToastController {
  const [current, setCurrent] = createSignal<ToastMessage | undefined>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    setCurrent(undefined);
  };
  const show = (text: string, action?: ToastAction) => {
    setCurrent(action ? { text, action } : { text });
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      setCurrent(undefined);
    }, durationMs);
  };
  onCleanup(() => {
    clearTimeout(timer);
    timer = undefined;
  });
  return { current, show, clear };
}

export function Toast(p: { toast: ToastController; class?: string; testid?: string }) {
  return (
    <Show when={p.toast.current()}>
      {(t) => (
        <div class={cx("toast", p.class)} role="status" aria-live="polite" data-testid={p.testid ?? "toast"}>
          <span>{t().text}</span>
          <Show when={t().action && (t().action!.live?.() ?? true) ? t().action : undefined}>
            {(a) => (
              <button
                class="link"
                type="button"
                data-testid={a().testid ?? "toast-action"}
                onClick={() => {
                  const run = a().run;
                  p.toast.clear();
                  run();
                }}
              >
                {a().label}
              </button>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}
