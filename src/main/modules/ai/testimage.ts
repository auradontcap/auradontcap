import { deflateSync } from 'node:zlib';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Buffer): number => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};


export function solidPng(w: number, h: number, rgb: [number, number, number]): Buffer {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export const TEST_COLORS: { fr: string; en: string[]; rgb: [number, number, number] }[] = [
  { fr: 'rouge', en: ['red'], rgb: [220, 30, 30] },
  { fr: 'vert', en: ['green'], rgb: [30, 170, 60] },
  { fr: 'bleu', en: ['blue'], rgb: [30, 70, 220] },
  { fr: 'jaune', en: ['yellow'], rgb: [240, 215, 20] },
];


export function answerMatches(answer: string, c: (typeof TEST_COLORS)[number]): boolean {
  const a = answer.toLowerCase();
  const names = (x: (typeof TEST_COLORS)[number]) => [x.fr, ...x.en];
  if (!names(c).some((n) => a.includes(n))) return false;
  return !TEST_COLORS.some((o) => o !== c && names(o).some((n) => a.includes(n)));
}
