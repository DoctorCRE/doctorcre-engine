import type { PickedFile } from "./deal-upload-queue.ts";

// Finder, Explorer and zip tools leave these beside real files; nobody means to file them.
const systemNames = new Set(["thumbs.db", "desktop.ini", "__macosx"]);
const isSystemFile = (name: string) => name.startsWith(".") || systemNames.has(name.toLowerCase());

const isFileEntry = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;
const isDirectoryEntry = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;

export function pickedFiles(files: Iterable<File>): PickedFile[] {
  return Array.from(files, (file) => ({ file, folder: "" })).filter(({ file }) => !isSystemFile(file.name));
}

// Each read returns one batch (100 in Chromium) until an empty batch says the folder is done.
async function children(reader: FileSystemDirectoryReader, read: FileSystemEntry[] = []): Promise<FileSystemEntry[]> {
  const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
  return batch.length ? children(reader, [...read, ...batch]) : read;
}

async function walk(entry: FileSystemEntry, folder: string): Promise<PickedFile[]> {
  if (isSystemFile(entry.name)) return [];
  if (isFileEntry(entry))
    return [{ file: await new Promise<File>((resolve, reject) => entry.file(resolve, reject)), folder }];
  if (!isDirectoryEntry(entry)) return [];
  const path = folder ? `${folder}/${entry.name}` : entry.name;
  return (await Promise.all((await children(entry.createReader())).map((child) => walk(child, path)))).flat();
}

/** The files in a drop, folders opened all the way down. Read the entries before the drop event returns. */
export function droppedFiles(data: DataTransfer): Promise<PickedFile[]> {
  const entries = Array.from(data.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry());
  const plain = pickedFiles(data.files);
  if (!entries.length || !entries.every((entry) => entry !== null)) return Promise.resolve(plain);
  return Promise.all(entries.map((entry) => walk(entry, "")))
    .then((found) => found.flat())
    .catch(() => plain);
}
