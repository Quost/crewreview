// The dashboard's addresses: `#/page`, `#/page/param` and `#/page/param?key=value`. Pure, so it is tested without a browser.

/** Every routed page, and whether it takes a parameter (the item, task, repository or history entry it opens). */
export const ROUTES = {
  setup: {},
  now: {},
  reviews: {},
  pulls: {},
  inbox: { param: true },
  tasks: { param: true },
  history: { param: true },
  stats: {},
  repos: { param: true },
  team: {},
  lenses: { param: true },
  limits: {},
  account: {},
} as const satisfies Record<string, { param?: true }>;

export type Page = keyof typeof ROUTES;
export const PAGES = Object.keys(ROUTES) as Page[];
/** Where an empty or unknown address lands. */
export const HOME: Page = "now";

export interface Route {
  page: Page;
  /** The rest of the path, decoded; it may hold slashes (`acme/shop`). Only on pages that take one. */
  param?: string;
  query: Readonly<Record<string, string>>;
}

/** What `navigate` and `<Link>` take: a page, its parameter and query. */
export interface RouteTarget {
  page: Page;
  param?: string;
  query?: Readonly<Record<string, string | undefined>>;
}

const isPage = (p: string): p is Page => Object.hasOwn(ROUTES, p);
const takesParam = (p: Page) => "param" in ROUTES[p];

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Reads an address hash. The `?` or `&` starts the query; the login token is never part of a route. */
export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const cut = raw.search(/[?&]/);
  const path = cut < 0 ? raw : raw.slice(0, cut);
  const params = new URLSearchParams(cut < 0 ? "" : raw.slice(cut + 1));
  params.delete("token");
  const [first = "", ...rest] = path.split("/");
  const page = isPage(first) ? first : HOME;
  const param = isPage(first) && takesParam(page) && rest.length ? rest.map(decode).join("/") : undefined;
  return { page, ...(param ? { param } : {}), query: Object.fromEntries(params) };
}

/** The address of a route. Each segment of the parameter is encoded, so `acme/shop` stays readable. */
export function buildHash(to: RouteTarget): string {
  const param = to.param && takesParam(to.page) ? `/${to.param.split("/").map(encodeURIComponent).join("/")}` : "";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(to.query ?? {})) if (v !== undefined && v !== "") params.set(k, v);
  const query = params.toString();
  return `#/${to.page}${param}${query ? `?${query}` : ""}`;
}

/**
 * The route an address shows, and the address to put in its place when an old form was used: `#/inbox?item=r12` (the
 * inbox before it had its own path) becomes `#/inbox/r12`. Nothing to redirect for an empty or unknown address.
 */
export function resolveHash(hash: string): { route: Route; redirect?: string } {
  const route = parseHash(hash);
  if (route.page === "inbox" && !route.param && route.query.item) {
    const { item, ...query } = route.query;
    const next: Route = { page: "inbox", param: item, query };
    return { route: next, redirect: buildHash(next) };
  }
  return { route };
}

/** True when two routes show the same thing. */
export function sameRoute(a: RouteTarget, b: RouteTarget): boolean {
  return buildHash(a) === buildHash(b);
}
