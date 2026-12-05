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
      linkDomains: [],
    });
    // Explicit props win.
    expect(
      resolveProviderOptions(
        { instanceUrl: "https://other.example.com", captureInstallReferrer: true },
        plugin,
      ),
    ).toEqual({
      instanceUrl: "https://other.example.com",
      captureInstallReferrer: true,
      linkDomains: [],
    });
    // Nothing configured: reading the install referrer stays on by default.
    expect(resolveProviderOptions({}, null)).toEqual({
      instanceUrl: undefined,
      captureInstallReferrer: true,
      linkDomains: [],
    });
  });

  it("links the instance's short-link domain to the app and hands it to the provider", () => {
    const config = withBetterRewards(
      { ios: { associatedDomains: ["applinks:acme.example.com"] } },
      {
        instanceUrl: "https://rewards.example.com",
        domains: ["acme.example.com"],
        trackingDomain: "https://GO.example.com/",
      },
    );
    // Universal Links and App Links cover the short-link domain, once.
    expect(config.ios?.associatedDomains).toEqual([
      "applinks:acme.example.com",
      "applinks:go.example.com",
    ]);
    expect(config.android?.intentFilters?.[0]?.data).toEqual([
      { scheme: "https", host: "acme.example.com" },
      { scheme: "https", host: "go.example.com" },
    ]);

    const extra = { default: { expoConfig: { extra: config.extra } } };
    const plugin = readPluginConfig(() => extra, {});
    expect(plugin?.linkDomains).toEqual(["go.example.com"]);
    expect(resolveProviderOptions({}, plugin).linkDomains).toEqual(["go.example.com"]);
    // An explicit prop wins over the plugin.
    expect(
      resolveProviderOptions({ linkDomains: ["links.example.com"] }, plugin).linkDomains,
    ).toEqual(["links.example.com"]);
    // Without trackingDomain nothing changes for the provider.
    expect(readPluginConfig(() => ({ expoConfig: { extra: pluginExtra } }), {})).not.toHaveProperty(
      "linkDomains",
    );
  });
});
