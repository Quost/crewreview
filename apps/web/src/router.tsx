import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { buildHash, resolveHash, type Route, type RouteTarget } from "./routes.ts";

// The address hash is the app's state of record: one route at a time, read with useRoute(), changed with navigate()
// or a <Link>. Back and forward work because every push is a real hash change.

/** Asked before the page changes (not the parameter): false keeps the current page, and the guard puts the address back. */
export type NavigationGuard = (oldURL: string, newHash: string) => boolean;

let current: Route | undefined;
let guard: NavigationGuard | undefined;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

/** Reads the address again, putting an old form of it (`#/inbox?item=…`) in its place without a history entry. */
function read(): Route {
  const { route, redirect } = resolveHash(location.hash);
  if (redirect) history.replaceState(history.state, "", redirect);
  return route;
}

function onHashChange(e: HashChangeEvent) {
  const { route } = resolveHash(location.hash);
  const leaving = current !== undefined && route.page !== current.page;
  if (leaving && guard && !guard(e.oldURL, location.hash)) return;
  current = read();
  emit();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) addEventListener("hashchange", onHashChange);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) removeEventListener("hashchange", onHashChange);
  };
}

function snapshot(): Route {
  current ??= read();
  return current;
}

/**
 * Reads the address again after something changed it with replaceState, which fires no event (the login token taken
 * out of it). Not on every render: a hash that changed but whose event hasn't fired yet must still meet the guard.
 */
export function syncRoute(): void {
  current = read();
  emit();
}

/** The route on screen. Re-renders when it changes. */
export function useRoute(): Route {
  return useSyncExternalStore(subscribe, snapshot);
}

/** The route now, outside React. */
export const currentRoute = (): Route => snapshot();

/** Sets the guard that asks before leaving a page with unsaved changes (see guard.tsx). */
export function setNavigationGuard(next: NavigationGuard | undefined): void {
  guard = next;
}

export type To = RouteTarget | `#${string}`;
const hashOf = (to: To) => (typeof to === "string" ? to : buildHash(to));

/**
 * Goes to a route. A push adds a history entry and passes the guard when the page changes; `replace` swaps the
 * current entry and skips the guard: for a selection the page makes itself (the first item, the next one after an
 * action) and for redirects, never for leaving a page the user is editing.
 */
export function navigate(to: To, options: { replace?: boolean } = {}): void {
  const hash = hashOf(to);
  if (hash === location.hash) return;
  if (options.replace) {
    history.replaceState(history.state, "", hash);
    current = read();
    emit();
    return;
  }
  location.hash = hash;
}

/** A link to a route: a real anchor (open in a new tab works), and `aria-current` when it is the route on screen. */
export function Link({ to, replace, current: mark, onClick, ...rest }: { to: To; replace?: boolean; current?: "page" | "true" | boolean } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const href = hashOf(to);
  return (
    <a
      {...rest}
      href={href}
      aria-current={mark === true ? "true" : mark || undefined}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (!replace || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to, { replace: true });
      }}
    />
  );
}
