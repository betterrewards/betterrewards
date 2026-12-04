import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

describe("@betterrewards/expo npm package readiness", () => {
  it("declares valid public npm metadata and matching Android version", () => {
    const pkg = JSON.parse(readFileSync(resolve(pkgDir, "package.json"), "utf8")) as {
      name: string;
      version: string;
      private?: boolean;
      license: string;
      publishConfig?: { access?: string };
      files?: string[];
      repository?: { url?: string };
    };

    expect(pkg.name).toBe("@betterrewards/expo");
    expect(pkg.private).not.toBe(true);
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(pkg.license).toBe("MIT");
    expect(pkg.publishConfig?.access).toBe("public");
    // npm's normalized form, so publishing does not rewrite it.
    expect(pkg.repository?.url).toMatch(/^git\+https:\/\//);
    expect(pkg.files).toEqual(
      expect.arrayContaining([
        "dist",
        // The sources the published source maps point to.
        "src",
        "plugin/src",
        "app.plugin.js",
        "expo-module.config.json",
        "ios",
        "android",
        "README.md",
        "LICENSE",
      ]),
    );

    const gradle = readFileSync(resolve(pkgDir, "android/build.gradle"), "utf8");
    expect(gradle).toContain(`version = '${pkg.version}'`);
    expect(gradle).toContain(`versionName "${pkg.version}"`);

    for (const entry of pkg.files ?? []) {
      if (entry === "dist") continue;
      expect(existsSync(resolve(pkgDir, entry)), `missing published file: ${entry}`).toBe(true);
    }
  });

  it("loads compiled ESM, CJS, and CommonJS app.plugin.js cleanly when dist/ is built", async () => {
    const esmEntry = resolve(pkgDir, "dist/esm/index.js");
    const cjsEntry = resolve(pkgDir, "dist/cjs/index.js");
    const pluginEntry = resolve(pkgDir, "app.plugin.js");
    if (!existsSync(esmEntry) || !existsSync(cjsEntry)) return;

    const esmMod = (await import(pathToFileURL(esmEntry).href)) as Record<string, unknown>;
    expect(typeof esmMod.createBetterRewardsClient).toBe("function");
    expect(typeof esmMod.BetterRewardsProvider).toBe("function");
    expect(typeof esmMod.useBetterRewards).toBe("function");

    const cjsMod = require(cjsEntry) as Record<string, unknown>;
    expect(typeof cjsMod.createBetterRewardsClient).toBe("function");
    expect(typeof cjsMod.BetterRewardsProvider).toBe("function");
    expect(typeof cjsMod.useBetterRewards).toBe("function");

    // Expo CLI loads app.plugin.js via CommonJS require().
    const plugin = require(pluginEntry) as (
      config: Record<string, unknown>,
      props?: Record<string, unknown>,
    ) => Record<string, unknown>;
    expect(typeof plugin).toBe("function");
    const configured = plugin(
      {},
      { instanceUrl: "https://rewards.example.com", domains: ["example.com"] },
    );
    expect(configured.ios).toEqual({ associatedDomains: ["applinks:example.com"] });
  });
});
