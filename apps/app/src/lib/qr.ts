import qrcode from "qrcode-generator";

/** The QR modules of `value` (dark cells), with a 2-module quiet zone. */
export function qrModules(value: string) {
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  const dark: [number, number][] = [];
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) dark.push([col + 2, row + 2]);
    }
  }
  return { dark, size: count + 4 };
}

/** The same as one SVG path. */
export function qrPath(value: string) {
  const { dark, size } = qrModules(value);
  return { path: dark.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join(""), size };
}
