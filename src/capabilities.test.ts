import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

type ScopeEntry = { url?: unknown; path?: unknown; app?: unknown };
type PermissionEntry = string | { identifier: string; allow?: ScopeEntry[]; deny?: ScopeEntry[] };
type CapabilityFile = {
  file: string;
  identifier: string;
  permissions: PermissionEntry[];
};

const capabilitiesDir = new URL("../src-tauri/capabilities/", import.meta.url);
const capabilities: CapabilityFile[] = readdirSync(capabilitiesDir)
  .filter((name) => name.endsWith(".json"))
  .map((file) => {
    const parsed = JSON.parse(readFileSync(new URL(file, capabilitiesDir), "utf8"));
    return {
      file,
      identifier: parsed.identifier,
      permissions: parsed.permissions ?? [],
    };
  });

const permissionId = (entry: PermissionEntry): string => (typeof entry === "string" ? entry : entry.identifier);

const ALLOWED_OPENER_URLS = new Set(["http://*", "https://*"]);
const FORBIDDEN_PERMISSIONS = new Set([
  "opener:default",
  "opener:allow-default-urls",
  "opener:allow-open-path",
  "process:default",
]);

test("desktop capabilities never grant broad opener or process defaults", () => {
  assert.ok(capabilities.length > 0, "expected at least one Tauri capability file");
  for (const cap of capabilities) {
    for (const entry of cap.permissions) {
      const id = permissionId(entry);
      assert.ok(!FORBIDDEN_PERMISSIONS.has(id), `${cap.file} grants forbidden permission ${id}`);
    }
  }
});

test("opener permissions allow only http://* and https://* URLs plus reveal-item-in-dir", () => {
  const defaultCap = capabilities.find((c) => c.file === "default.json");
  assert.ok(defaultCap, "expected src-tauri/capabilities/default.json");

  let sawScopedOpenUrl = false;
  let sawRevealInDir = false;

  for (const cap of capabilities) {
    for (const entry of cap.permissions) {
      const id = permissionId(entry);
      if (!id.startsWith("opener:")) continue;

      if (id === "opener:allow-reveal-item-in-dir") {
        sawRevealInDir = true;
        continue;
      }

      assert.equal(id, "opener:allow-open-url", `${cap.file} grants unexpected opener permission ${id}`);
      assert.equal(typeof entry, "object", `${cap.file} must scope opener:allow-open-url with an allow list`);
      assert.ok(
        entry !== null && typeof entry === "object" && Array.isArray(entry.allow) && entry.allow.length > 0,
        `${cap.file} opener:allow-open-url must define a non-empty allow scope`,
      );

      for (const scope of entry.allow) {
        assert.equal(scope.path, undefined, `${cap.file} opener:allow-open-url must not allow filesystem paths`);
        assert.ok(
          typeof scope.url === "string" && ALLOWED_OPENER_URLS.has(scope.url),
          `${cap.file} opener:allow-open-url contains disallowed scheme/pattern: ${String(scope.url)}`,
        );
      }
      sawScopedOpenUrl = true;
    }
  }

  assert.ok(sawScopedOpenUrl, "default capability must grant scoped opener:allow-open-url");
  assert.ok(sawRevealInDir, "default capability must grant opener:allow-reveal-item-in-dir");
});

test("process permissions grant only process:allow-restart", () => {
  const processPermissions = capabilities.flatMap((cap) =>
    cap.permissions
      .map((entry) => ({ file: cap.file, id: permissionId(entry) }))
      .filter(({ id }) => id.startsWith("process:")),
  );
  assert.ok(processPermissions.length > 0, "expected process:allow-restart to be granted");
  for (const { file, id } of processPermissions) {
    assert.equal(id, "process:allow-restart", `${file} grants unexpected process permission ${id}`);
  }
});
