/** A host's name without any port: `ghe.corp:8443` is `ghe.corp`; an IPv6 literal in brackets keeps its brackets. */
export function hostName(host: string): string {
  return host.replace(/:\d+$/, "");
}

/** The address a GitHub account commits with when its profile has no public email. */
export function githubNoreply(host: string, id: number, login: string): string {
  const name = hostName(host);
  return `${id}+${login}@${name === "github.com" ? "users.noreply.github.com" : `users.noreply.${name}`}`;
}
