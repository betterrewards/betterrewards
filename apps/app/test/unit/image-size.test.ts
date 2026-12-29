import { describe, expect, it } from "vitest";
import { rasterImageSize } from "~/lib/image-sniff";
import { pngOf } from "../helpers/images";

const riff = (chunk: string, rest: number[]) => {
  const head = new TextEncoder().encode(`RIFF....WEBP${chunk}....`);
  const bytes = new Uint8Array(head.length + rest.length);
  bytes.set(head);
  bytes.set(rest, head.length);
  return bytes;
};

describe("the size of an uploaded image", () => {
  it("is read from a PNG's header", () => {
    expect(rasterImageSize(pngOf(1270, 760))).toEqual({ width: 1270, height: 760 });
  });

  it("is read from a JPEG's frame, past the segments before it", () => {
    const jpeg = Uint8Array.from(
      [
        "ffd8",
        "ffe000040102",
        // A Huffman table's marker (C4) lies in the frame markers' range and is not one.
        "ffc4000300",
        "ffc200110802f804f6030000",
      ]
        .join("")
        .match(/../g) ?? [],
      (hex) => Number.parseInt(hex, 16),
    );
    expect(rasterImageSize(jpeg)).toEqual({ width: 1270, height: 760 });
  });

  it("is read from every kind of WebP", () => {
    const extended = riff("VP8X", [0, 0, 0, 0, 0xf5, 0x04, 0x00, 0xf7, 0x02, 0x00]);
    expect(rasterImageSize(extended)).toEqual({ width: 1270, height: 760 });
    const lossy = riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0xf6, 0x04, 0xf8, 0x02]);
    expect(rasterImageSize(lossy)).toEqual({ width: 1270, height: 760 });
    const bits = (1270 - 1) | ((760 - 1) << 14);
    const lossless = riff("VP8L", [0x2f, bits, bits >>> 8, bits >>> 16, bits >>> 24]);
    expect(rasterImageSize(lossless)).toEqual({ width: 1270, height: 760 });
  });

  it("is unknown for a file cut short, or one that is no image", () => {
    expect(rasterImageSize(pngOf(0, 760))).toBeNull();
    expect(
      rasterImageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0, 0, 0, 0])),
    ).toBeNull();
    expect(rasterImageSize(new TextEncoder().encode("<svg width='900' height='900'/>"))).toBeNull();
  });
});
