import { describe, expect, it } from "vitest";
import withBetterRewards from "../plugin/src/index";
import { readPluginConfig } from "../src/native";
import { resolveProviderOptions } from "../src/react";

const pluginExtra = withBetterRewards(
  {},
  { instanceUrl: "https://rewards.example.com", androidInstallReferrer: false },
).extra;

describe("Config Plugin options reach the provider", () => {
  it("reads extra.betterrewards through expo-constants", () => {
    const constants = { default: { expoConfig: { extra: pluginExtra } } };
    expect(readPluginConfig(() => constants, {})).toEqual({
      instanceUrl: "https://rewards.example.com",
      androidInstallReferrer: false,
    });
  });

  it("falls back to the native constants module's embedded manifest", () => {
    const root = {
      expo: {
        modules: { ExponentConstants: { manifest: JSON.stringify({ extra: pluginExtra }) } },
      },
    };
    expect(readPluginConfig(() => null, root)?.instanceUrl).toBe("https://rewards.example.com");
  });

  it("returns null when the plugin is not configured", () => {
    expect(readPluginConfig(() => null, {})).toBeNull();
    expect(readPluginConfig(() => ({ expoConfig: { extra: {} } }), {})).toBeNull();
  });

  it("uses the plugin's instanceUrl and androidInstallReferrer when the provider omits them", () => {
    const plugin = { instanceUrl: "https://rewards.example.com", androidInstallReferrer: false };
    expect(resolveProviderOptions({}, plugin)).toEqual({
      instanceUrl: "https://rewards.example.com",
      captureInstallReferrer: false,
    });
    // Explicit props win.
    expect(
      resolveProviderOptions(
        { instanceUrl: "https://other.example.com", captureInstallReferrer: true },
        plugin,
      ),
    ).toEqual({ instanceUrl: "https://other.example.com", captureInstallReferrer: true });
    // Nothing configured: reading the install referrer stays on by default.
    expect(resolveProviderOptions({}, null)).toEqual({
      instanceUrl: undefined,
      captureInstallReferrer: true,
    });
  });
});
