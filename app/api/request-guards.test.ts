import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const API_ROOT = join(process.cwd(), "app/api");
const routes = readdirSync(API_ROOT, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith("route.ts") && !path.startsWith("auth"));

/** Creating or choosing an organization does not write to the one on screen. */
const WITHOUT_ORGANIZATION = ["organizations/route.ts", "organizations/active/route.ts"];

describe("temporary password gate", () => {
  it("finds the API routes", () => expect(routes.length).toBeGreaterThan(0));

  it.each(routes)("%s checks for a pending password change in every handler", (path) => {
    const source = readFileSync(join(API_ROOT, path), "utf8");
    const handlers = source.match(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g) || [];
    const checks = source.match(/session\.mustChangePassword|requireOwnerContext\(request\);/g) || [];
    expect(checks.length).toBe(handlers.length);
  });
});

describe("organization guard", () => {
  it.each(routes.filter((path) => !WITHOUT_ORGANIZATION.includes(path)))("%s checks the organization in every write", (path) => {
    const source = readFileSync(join(API_ROOT, path), "utf8");
    const writes = source.match(/export async function (POST|PUT|PATCH|DELETE)\b/g) || [];
    const checks = source.match(/isForAnotherOrganization\(request, session\)|requireOwnerContext\(request\);/g) || [];
    expect(checks.length).toBeGreaterThanOrEqual(writes.length);
  });
});
