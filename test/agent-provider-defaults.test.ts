import assert from "node:assert/strict";
import test from "node:test";
import { resolveProvider, selectConfiguredModel, selectDefaultModel, selectProviderMode } from "../server/agents";

const entries = [
  { provider: "codex", enabled: true, status: "ready" },
  { provider: "claude", enabled: true, status: "ready" },
  { provider: "pi", enabled: true, status: "loading" },
] as Parameters<typeof resolveProvider>[1];

test("Paseo default follows the first enabled ready provider in snapshot order", () => {
  assert.equal(resolveProvider("paseo-default", entries), "codex");
  assert.equal(resolveProvider("paseo-default", entries.slice(1)), "claude");
  assert.equal(resolveProvider("claude", entries), "claude", "explicit provider selection is retained");
  assert.equal(resolveProvider("paseo-default", [{ ...entries[2], enabled: false }]), undefined);
});

test("provider default model wins over the first selectable model", () => {
  const models = [
    { id: "hidden", provider: "claude", label: "Hidden", isSelectable: false },
    { id: "first", provider: "claude", label: "First" },
    { id: "default", provider: "claude", label: "Default", isDefault: true },
  ] as NonNullable<Parameters<typeof selectDefaultModel>[0]>;
  assert.equal(selectDefaultModel(models)?.id, "default");
  assert.equal(selectDefaultModel(models.slice(0, 2))?.id, "first");
});

test("stale or unavailable explicit models fall back to the provider default", () => {
  const models = [
    { id: "hidden", provider: "claude", label: "Hidden", isSelectable: false },
    { id: "first", provider: "claude", label: "First" },
    { id: "default", provider: "claude", label: "Default", isDefault: true },
  ] as NonNullable<Parameters<typeof selectDefaultModel>[0]>;
  assert.equal(selectConfiguredModel(models, "claude", "removed-model")?.id, "default");
  assert.equal(selectConfiguredModel(models, "claude", "claude/removed-model")?.id, "default");
  assert.equal(selectConfiguredModel(models, "claude", "first")?.id, "first");
  assert.equal(selectConfiguredModel(models, "claude", "hidden")?.id, "default");
});

test("Claude's read-only agents use its explicit-approval mode so MCP tools can be approved", () => {
  const claude = { provider: "claude", enabled: true, status: "ready", modes: [
    { id: "default", label: "Always Ask" },
    { id: "acceptEdits", label: "Accept edits" },
  ], defaultModeId: "default" } as NonNullable<Parameters<typeof selectProviderMode>[0]>;
  assert.equal(selectProviderMode(claude, "read-only"), "default");
  assert.equal(selectProviderMode(claude, "read-only", "claude"), "default", "explicit Claude/model keys use Claude mode mapping");
  assert.equal(selectProviderMode(claude, "acceptEdits"), "acceptEdits");
  const bypassDefault = { ...claude,
    modes: [...(claude.modes ?? []), { id: "bypassPermissions", label: "Bypass" }], defaultModeId: "bypassPermissions" };
  assert.equal(selectProviderMode(bypassDefault, "read-only"), "bypassPermissions", "stock roles follow the configured Paseo default");
  assert.equal(selectProviderMode(bypassDefault, "bypassPermissions"), "bypassPermissions", "explicit bypass mode is retained");
  const noApprovalMode = { ...claude, modes: [{ id: "auto", label: "Auto" }], defaultModeId: "missing" } as NonNullable<Parameters<typeof selectProviderMode>[0]>;
  assert.equal(selectProviderMode(noApprovalMode, "read-only"), undefined);
  assert.equal(selectProviderMode(undefined, "read-only", "claude"), undefined, "missing Claude catalog data must not send a Codex mode ID");
  assert.equal(selectProviderMode(undefined, "read-only"), "read-only");
});
