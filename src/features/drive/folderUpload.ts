/**
 * Folders from the device: picked with a folder picker, or dropped. Each file
 * comes with its path inside what was chosen, the folder's own name first,
 * such as "Trip/Day 1/a.jpg", so the drive can keep the tree.
 */

/** A file inside a picked or dropped folder. */
export interface FolderFile {
  file: File;
  /** "Trip/Day 1/a.jpg". */
  path: string;
}

export interface PickedTree {
  files: FolderFile[];
  /** Folders with nothing in them, as "Trip/Empty". A folder picker can't report these. */
  emptyFolders: string[];
}

/** Files from a folder picker (`webkitdirectory`), which knows their paths. */
export function fromFolderPicker(files: readonly File[]): PickedTree {
  return {
    files: files.map((file) => ({ file, path: file.webkitRelativePath || file.name })),
    emptyFolders: [],
  };
}

/**
 * What was dropped, if it holds a folder: walked into the files at every
 * level. Null for a drop of plain files, which upload as before.
 *
 * Must be called during the drop event: the entries can't be read after it.
 */
export function droppedTree(data: DataTransfer): Promise<PickedTree> | null {
  const entries = [...data.items]
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (!entries.some((entry) => entry.isDirectory)) return null;
  return (async () => {
    const tree: PickedTree = { files: [], emptyFolders: [] };
    for (const entry of entries) await walk(entry, "", tree);
    return tree;
  })();
}

async function walk(entry: FileSystemEntry, parent: string, tree: PickedTree): Promise<void> {
  const path = parent ? `${parent}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    tree.files.push({ file, path });
    return;
  }
  const children = await readAll((entry as FileSystemDirectoryEntry).createReader());
  if (children.length === 0) tree.emptyFolders.push(path);
  for (const child of children) await walk(child, path, tree);
}

/** Every entry in a folder: the reader hands them over in batches until an empty one. */
async function readAll(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}
