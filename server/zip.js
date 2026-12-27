// Writes a ZIP file piece by piece, so many photos never have to be in memory together.
// The files are stored as they are: photos do not get smaller by compressing them again.
import { once } from 'node:events';
import { crc32 } from 'node:zlib';

const u16 = (n) => [n & 255, (n >> 8) & 255];
const u32 = (n) => [...u16(n & 0xffff), ...u16(n >>> 16)];
const UTF8 = 0x800; // the names are UTF-8, for Hebrew
const dosTime = (d) => [...u16((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)),
  ...u16(((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate())];

/** files: an iterable (or async iterable) of { name, data, date }. Stops quietly if the reader goes away. */
export async function writeZip(out, files) {
  const list = [];
  let at = 0;
  const write = async (bytes) => {
    at += bytes.length;
    if (!out.write(bytes)) await Promise.race([once(out, 'drain'), once(out, 'close')]);
  };
  for await (const { name, data, date } of files) {
    if (out.destroyed) return;
    const path = Buffer.from(name);
    const about = [...u16(20), ...u16(UTF8), ...u16(0), ...dosTime(date), ...u32(crc32(data)), ...u32(data.length), ...u32(data.length), ...u16(path.length), ...u16(0)];
    list.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, ...u16(20), ...about, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(at)]), path]));
    await write(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4, ...about]), path]));
    await write(data);
  }
  if (out.destroyed) return;
  const start = at;
  for (const entry of list) await write(entry);
  out.end(Buffer.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(list.length), ...u16(list.length), ...u32(at - start), ...u32(start), 0, 0]));
}
