import {
  generateKeyPairSync,
  type KeyObject,
  sign as cryptoSign,
  X509Certificate,
} from "node:crypto";

// Minimal RFC 5280 DER X.509 v3 certificate generator for tests (no external openssl binary needed).

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(value: number): Buffer {
  const bytes: number[] = [];
  let n = value;
  do {
    bytes.unshift(n & 0xff);
    n >>= 8;
  } while (n > 0);
  if ((bytes[0] ?? 0) & 0x80) bytes.unshift(0x00);
  return derTag(0x02, Buffer.from(bytes));
}

function derBitString(content: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), content]));
}

function derOid(bytes: number[]): Buffer {
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8(value: string): Buffer {
  return derTag(0x0c, Buffer.from(value, "utf8"));
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function derUtcTime(date: Date): Buffer {
  const yy = pad2(date.getUTCFullYear() % 100);
  const mm = pad2(date.getUTCMonth() + 1);
  const dd = pad2(date.getUTCDate());
  const hh = pad2(date.getUTCHours());
  const mi = pad2(date.getUTCMinutes());
  const ss = pad2(date.getUTCSeconds());
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

function derName(commonName: string): Buffer {
  // OID 2.5.4.3 = id-at-commonName
  const cnAttr = derSequence([derOid([0x55, 0x04, 0x03]), derUtf8(commonName)]);
  return derSequence([derSet([cnAttr])]);
}

// OID 1.2.840.10045.4.3.2 = ecdsa-with-SHA256
const ECDSA_SHA256_ALG = derSequence([derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])]);

function createTestCert(input: {
  serial: number;
  subjectCn: string;
  issuerCn: string;
  subjectPublicKey: KeyObject;
  issuerPrivateKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
}): X509Certificate {
  const spki = input.subjectPublicKey.export({ type: "spki", format: "der" });
  const version = derTag(0xa0, derInteger(2)); // v3
  const tbs = derSequence([
    version,
    derInteger(input.serial),
    ECDSA_SHA256_ALG,
    derName(input.issuerCn),
    derSequence([derUtcTime(input.notBefore), derUtcTime(input.notAfter)]),
    derName(input.subjectCn),
    Buffer.isBuffer(spki) ? spki : Buffer.from(spki),
  ]);
  const signature = cryptoSign("sha256", tbs, input.issuerPrivateKey);
  const certDer = derSequence([tbs, ECDSA_SHA256_ALG, derBitString(signature)]);
  return new X509Certificate(certDer);
}

export type TestAppleChain = {
  rootCert: X509Certificate;
  intermediateCert: X509Certificate;
  leafCert: X509Certificate;
  leafPrivateKey: KeyObject;
  x5c: [string, string, string];
  rootFingerprint: string;
  signJws(payload: Record<string, unknown>, extraHeader?: Record<string, unknown>): string;
};

/** Generates a realistic 3-certificate EC P-256 chain (Root -> Intermediate -> Leaf) for JWS tests. */
export function createTestAppleChain(options?: {
  notBefore?: Date;
  notAfter?: Date;
}): TestAppleChain {
  // Wide default window so suites may pin business time anywhere in 2025-2028.
  const notBefore = options?.notBefore ?? new Date("2025-01-01T00:00:00.000Z");
  const notAfter = options?.notAfter ?? new Date("2028-01-01T00:00:00.000Z");

  const rootKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const interKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const leafKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

  const rootCert = createTestCert({
    serial: 1,
    subjectCn: "Test Apple Root CA - G3",
    issuerCn: "Test Apple Root CA - G3",
    subjectPublicKey: rootKeys.publicKey,
    issuerPrivateKey: rootKeys.privateKey,
    notBefore,
    notAfter,
  });
  const intermediateCert = createTestCert({
    serial: 2,
    subjectCn: "Test Apple WWDR Intermediate",
    issuerCn: "Test Apple Root CA - G3",
    subjectPublicKey: interKeys.publicKey,
    issuerPrivateKey: rootKeys.privateKey,
    notBefore,
    notAfter,
  });
  const leafCert = createTestCert({
    serial: 3,
    subjectCn: "Test App Store Notification Leaf",
    issuerCn: "Test Apple WWDR Intermediate",
    subjectPublicKey: leafKeys.publicKey,
    issuerPrivateKey: interKeys.privateKey,
    notBefore,
    notAfter,
  });

  const x5c: [string, string, string] = [
    leafCert.raw.toString("base64"),
    intermediateCert.raw.toString("base64"),
    rootCert.raw.toString("base64"),
  ];

  return {
    rootCert,
    intermediateCert,
    leafCert,
    leafPrivateKey: leafKeys.privateKey,
    x5c,
    rootFingerprint: rootCert.fingerprint256.replaceAll(":", ""),
    signJws(payload, extraHeader = {}) {
      const header = Buffer.from(JSON.stringify({ alg: "ES256", x5c, ...extraHeader })).toString(
        "base64url",
      );
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const signingInput = `${header}.${body}`;
      const sig = cryptoSign("sha256", Buffer.from(signingInput, "ascii"), {
        key: leafKeys.privateKey,
        dsaEncoding: "ieee-p1363",
      });
      return `${signingInput}.${sig.toString("base64url")}`;
    },
  };
}
