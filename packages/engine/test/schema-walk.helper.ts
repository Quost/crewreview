import type { z } from "zod";

/** Every string a schema accepts, as a path: `harness.acp[].command[]`, `seats.*.model`. */
export function stringLeaves(schema: z.ZodType, path = "", out = new Set<string>()): Set<string> {
  const def = (schema as unknown as { _zod: { def: any } })._zod.def;
  switch (def.type) {
    case "string":
      out.add(path);
      break;
    case "object":
      for (const [k, v] of Object.entries(def.shape as Record<string, z.ZodType>)) stringLeaves(v, path ? `${path}.${k}` : k, out);
      break;
    case "array":
      stringLeaves(def.element, `${path}[]`, out);
      break;
    case "record":
      stringLeaves(def.valueType, `${path}.*`, out);
      break;
    case "union":
      for (const o of def.options as z.ZodType[]) stringLeaves(o, path, out);
      break;
    case "pipe":
      stringLeaves(def.in, path, out);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "readonly":
    case "catch":
      stringLeaves(def.innerType, path, out);
      break;
    default:
      // enums, literals, numbers and booleans can't hold a free-form secret.
      break;
  }
  return out;
}

/** An object with `value` at the path, and nothing else. */
export function plant(path: string, value: string): unknown {
  const steps = path.match(/[^.[\]]+|\[\]/g) ?? [];
  let node: unknown = value;
  for (const step of steps.reverse()) node = step === "[]" ? [node] : { [step === "*" ? "some-name" : step]: node };
  return node;
}
