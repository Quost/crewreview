/**
 * The team as the dashboard edits it (docs/plans/crew-mode.md): the seats the crew can hire, and which of them do each
 * job. The page sends what it read and what you changed; this decides whether it's a team that can be written to
 * config.toml, and in which shape.
 */
import { BALANCES, type Balance } from "./seats.ts";

/** The jobs [roles] may name. */
export const TEAM_ROLES = ["review", "verify", "attend", "plan", "build"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/** A seat: a harness, and what to ask it for. */
export interface TeamSeat {
  harness: string;
  model?: string;
  effort?: string;
  /** Most agent runs this seat makes a day. Unset: only limits.dailyRuns. */
  dailyRuns?: number;
}

/** A job: the seats that do it, in order, and how they share it. */
export interface TeamJob {
  seats: string[];
  balance: Balance;
}

export interface TeamDraft {
  seats: Record<string, TeamSeat>;
  roles: Partial<Record<TeamRole, TeamJob>>;
}

/** A seat name, or a harness id: lowercase letters, digits and single hyphens. */
const ID = /^[a-z0-9][a-z0-9-]*$/;

const isTable = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

/**
 * Check a team and return it trimmed and in a fixed order, or the first thing wrong with it (`field` names the input
 * to point at). A job may name a seat or, like the config file, a harness with its own settings; `harnesses` are the
 * ids that exist, so a typo is refused here instead of silently routing a job nowhere. A job with no seats is left out:
 * it works as before, on the default harness and its fallbacks.
 */
export function normalizeTeam(input: unknown, opts: { harnesses?: readonly string[] } = {}): { team: TeamDraft } | { error: string; field?: string } {
  if (!isTable(input)) return { error: "the team must be a table" };
  const known = new Set(opts.harnesses ?? []);

  const rawSeats = input.seats ?? {};
  if (!isTable(rawSeats)) return { error: "seats must be a table", field: "seats" };
  const seats: Record<string, TeamSeat> = {};
  for (const [id, value] of Object.entries(rawSeats)) {
    if (!ID.test(id)) return { error: `"${id}" isn't a seat name: lowercase letters, digits and single hyphens`, field: `seats.${id}` };
    if (!isTable(value)) return { error: `${id} must be a table`, field: `seats.${id}` };
    const harness = text(value.harness);
    if (!harness || !ID.test(harness)) return { error: `${id} needs a harness`, field: `seats.${id}.harness` };
    const seat: TeamSeat = { harness };
    const model = text(value.model);
    if (model) seat.model = model;
    const effort = text(value.effort);
    if (effort) seat.effort = effort;
    const runs = value.dailyRuns;
    if (runs !== undefined && runs !== null && runs !== "") {
      const n = Number(runs);
      if (!Number.isInteger(n) || n < 1) return { error: `${id}: runs a day is a whole number from 1`, field: `seats.${id}.dailyRuns` };
      seat.dailyRuns = n;
    }
    seats[id] = seat;
  }

  const rawRoles = input.roles ?? {};
  if (!isTable(rawRoles)) return { error: "roles must be a table", field: "roles" };
  for (const role of Object.keys(rawRoles)) {
    if (!(TEAM_ROLES as readonly string[]).includes(role)) return { error: `there's no job called ${role}`, field: `roles.${role}` };
  }
  const roles: Partial<Record<TeamRole, TeamJob>> = {};
  for (const role of TEAM_ROLES) {
    const value = rawRoles[role];
    if (value === undefined) continue;
    const list = Array.isArray(value) ? value : isTable(value) ? value.seats : undefined;
    const balance = isTable(value) && value.balance !== undefined ? String(value.balance) : "order";
    if (!Array.isArray(list)) return { error: `${role} needs a list of seats`, field: `roles.${role}.seats` };
    if (!(BALANCES as readonly string[]).includes(balance)) return { error: `${role}: balance is ${BALANCES.join(", ")}`, field: `roles.${role}.balance` };
    const chosen: string[] = [];
    for (const id of list) {
      if (typeof id !== "string" || !ID.test(id)) return { error: `${role}: "${String(id)}" isn't a seat`, field: `roles.${role}.seats` };
      if (!seats[id] && !known.has(id)) return { error: `${role}: there's no seat called ${id}`, field: `roles.${role}.seats` };
      if (!chosen.includes(id)) chosen.push(id);
    }
    if (chosen.length) roles[role] = { seats: chosen, balance: balance as Balance };
  }

  return { team: { seats, roles } };
}
