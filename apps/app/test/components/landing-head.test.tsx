import { describe, expect, it, vi } from "vitest";

// The head is all this tests; the server functions behind beforeLoad are never called.
vi.mock("~/server/fns/portal", () => ({ getPublicDirectoryFn: async () => null }));
vi.mock("~/server/fns/session", () => ({ getViewer: async () => null }));

const { Route } = await import("~/routes/index");

type HeadInput = Parameters<NonNullable<typeof Route.options.head>>[0];
type Directory = NonNullable<HeadInput["loaderData"]>;

// Only loaderData matters to this head; the rest of the context is not read.
const head = (loaderData: Directory | undefined) =>
  Route.options.head!({ loaderData } as unknown as HeadInput);

describe("the public directory's head", () => {
  it("names the company when the directory loaded", async () => {
    const directory = {
      company: { name: "Podwise", tagline: null, about: null, logoUrl: null },
      programs: [],
    } as unknown as Directory;
    const { meta } = await head(directory);
    expect(meta).toContainEqual({ title: "Podwise · Partner programs" });
  });

  it("adds nothing when the directory did not load, so the real error is what shows", async () => {
    // beforeLoad failed (say, the database timed out): there is no loader data.
    expect(await head(undefined)).toEqual({});
  });
});
