import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const API_ROOT = join(process.cwd(), "app/api");
const routes = readdirSync(API_ROOT, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith("route.ts") && !path.startsWith("auth"));

describe("temporary password gate", () => {
  it("finds the API routes", () => expect(routes.length).toBeGreaterThan(0));

  it.each(routes)("%s checks for a pending password change in every handler", (path) => {
    const source = readFileSync(join(API_ROOT, path), "utf8");
    const handlers = source.match(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g) || [];
    const checks = source.match(/session\.mustChangePassword|requireOwnerContext\(\);/g) || [];
    expect(checks.length).toBe(handlers.length);
  });
});
