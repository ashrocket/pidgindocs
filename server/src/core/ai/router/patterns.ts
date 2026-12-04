import { TASK_KINDS, type TaskPattern } from "./types";

/** True when a value is `*`, a task kind, or the prefix of a task kind followed by `.*`. */
export function isTaskPattern(value: unknown): value is TaskPattern {
  if (typeof value !== "string") return false;
  if (value === "*" || (TASK_KINDS as readonly string[]).includes(value)) return true;
  if (!value.endsWith(".*") || value.length < 3) return false;
  const prefix = value.slice(0, -1);
  return TASK_KINDS.some((task) => task.startsWith(prefix));
}

/** True when a task matches one pattern. */
export function taskMatches(pattern: TaskPattern, task: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) return task.startsWith(pattern.slice(0, -1));
  return pattern === task;
}

/** True when a task matches `all` or any pattern of a list. An empty list matches nothing. */
export function anyTaskMatches(patterns: readonly TaskPattern[] | "all", task: string): boolean {
  return patterns === "all" || patterns.some((pattern) => taskMatches(pattern, task));
}
