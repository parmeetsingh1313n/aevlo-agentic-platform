// Next calls this inside the navigation transition, after navigation guards.
export function onRouterTransitionStart(url: string) {
  const destination = new URL(url, window.location.href);
  if (destination.origin === window.location.origin) {
    window.dispatchEvent(new CustomEvent("aevlo:navigate", { detail: destination.pathname }));
  }
}
