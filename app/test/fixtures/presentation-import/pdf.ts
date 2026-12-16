import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

type Box = { x: number; y: number; width: number; height: number };
type Text = { x: number; y: number; text: string; size?: number };
type Image = Box & { pixels: { width: number; height: number; rgb: [number, number, number] } };
export type FixturePage = {
  width?: number;
  height?: number;
  texts?: Text[];
  images?: Image[];
  lines?: Box[];
  link?: { box: Box; uri: string };
};
type FixturePdf = { pages: FixturePage[]; userPassword?: string; openActionScript?: string };

const padding = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");

function rc4(key: Buffer, data: Buffer) {
  const state = Array.from({ length: 256 }, (_, index) => index);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + (state[i] ?? 0) + (key[i % key.length] ?? 0)) & 255;
    [state[i], state[j]] = [state[j] ?? 0, state[i] ?? 0];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + (state[i] ?? 0)) & 255;
    [state[i], state[j]] = [state[j] ?? 0, state[i] ?? 0];
    out[n] = (data[n] ?? 0) ^ (state[((state[i] ?? 0) + (state[j] ?? 0)) & 255] ?? 0);
  }
  return out;
}

const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();
const padded = (password: string) => Buffer.concat([Buffer.from(password, "latin1"), padding]).subarray(0, 32);

/** Standard security handler, revision 2: PDF.js refuses to open it without the user password. */
function encryption(userPassword: string, documentId: Buffer) {
  const owner = rc4(md5(padded(`${userPassword}-owner`)).subarray(0, 5), padded(userPassword));
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(-4);
  const key = md5(padded(userPassword), owner, permissions, documentId).subarray(0, 5);
  const user = rc4(key, padding);
  return `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString("hex")}> /U <${user.toString("hex")}> /P -4 >>`;
}

const escapeText = (text: string) => text.replace(/[\\()]/g, (match) => `\\${match}`);

export function buildPdf({ pages, userPassword, openActionScript }: FixturePdf) {
  const objects: (string | Buffer)[] = [];
  const add = (body: string | Buffer) => objects.push(body);
  const stream = (dictionary: string, bytes: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`, "latin1"),
      bytes,
      Buffer.from("\nendstream", "latin1"),
    ]);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const pageRefs: number[] = [];
  for (const page of pages) {
    const width = page.width ?? 612;
    const height = page.height ?? 792;
    const images = (page.images ?? []).map(({ pixels }) => {
      const raw = Buffer.alloc(pixels.width * pixels.height * 3);
      for (let offset = 0; offset < raw.length; offset += 3) raw.set(pixels.rgb, offset);
      add(
        stream(
          `/Type /XObject /Subtype /Image /Width ${pixels.width} /Height ${pixels.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`,
          deflateSync(raw),
        ),
      );
      return objects.length;
    });
    const content = [
      ...(page.texts ?? []).map(
        ({ x, y, text, size = 10 }) =>
          `BT /F1 ${size} Tf 1 0 0 1 ${x} ${height - y - size} Tm (${escapeText(text)}) Tj ET`,
      ),
      ...(page.images ?? []).map(
        (image, index) =>
          `q ${image.width} 0 0 ${image.height} ${image.x} ${height - image.y - image.height} cm /Im${index} Do Q`,
      ),
      ...(page.lines ?? []).map(
        (line) => `q 1 w ${line.x} ${height - line.y - line.height} ${line.width} ${line.height} re S Q`,
      ),
    ].join("\n");
    add(stream("", Buffer.from(content, "latin1")));
    const contentRef = objects.length;
    const annotations = page.link
      ? (() => {
          const { box, uri } = page.link;
          add(
            `<< /Type /Annot /Subtype /Link /Rect [${box.x} ${height - box.y - box.height} ${box.x + box.width} ${height - box.y}] /A << /S /URI /URI (${escapeText(uri)}) >> >>`,
          );
          return ` /Annots [${objects.length} 0 R]`;
        })()
      : "";
    const xobjects = images.map((ref, index) => `/Im${index} ${ref} 0 R`).join(" ");
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${contentRef} 0 R /Resources << /Font << /F1 3 0 R >> /XObject << ${xobjects} >> >>${annotations} >>`,
    );
    pageRefs.push(objects.length);
  }
  objects[1] = `<< /Type /Pages /Kids [${pageRefs.map((ref) => `${ref} 0 R`).join(" ")}] /Count ${pageRefs.length} >>`;
  if (openActionScript) {
    add(`<< /S /JavaScript /JS (${escapeText(openActionScript)}) >>`);
    objects[0] = `<< /Type /Catalog /Pages 2 0 R /OpenAction ${objects.length} 0 R >>`;
  }
  const documentId = md5(Buffer.from(JSON.stringify(pages)));
  if (userPassword) add(encryption(userPassword, documentId));
  const encrypt = userPassword ? objects.length : 0;

  const chunks = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets: number[] = [];
  let length = chunks[0]?.length ?? 0;
  objects.forEach((body, index) => {
    const chunk = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, "latin1"),
      typeof body === "string" ? Buffer.from(body, "latin1") : body,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    offsets.push(length);
    chunks.push(chunk);
    length += chunk.length;
  });
  const xref = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R /ID [<${documentId.toString("hex")}> <${documentId.toString("hex")}>]${encrypt ? ` /Encrypt ${encrypt} 0 R` : ""} >>`,
    "startxref",
    String(length),
    "%%EOF\n",
  ].join("\n");
  chunks.push(Buffer.from(xref, "latin1"));
  return new Uint8Array(Buffer.concat(chunks));
}
