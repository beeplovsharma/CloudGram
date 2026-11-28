import type { DriveItem, PinnedFolder } from "@/core/drive/types";

const KB = 1024;
const MB = 1024 * KB;

/** Made-up content that mirrors the design, until a real drive is connected. */
export function buildSampleDrive(now: Date) {
  const at = (daysAgo: number, hour: number, minute: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute).getTime();

  // name, owner, days ago, hour, minute, size
  const topLevel: [string, string | undefined, number, number, number, number][] = [
    ["brand-guide-v3.pdf", undefined, 0, 10, 42, 4.2 * MB],
    ["roadmap-2027.xlsx", "Rahul", 0, 10, 5, 312 * KB],
    ["hero-banner.png", "Asha", 0, 9, 58, 2.8 * MB],
    ["vendor-nda.docx", undefined, 1, 17, 20, 96 * KB],
    ["app-icons.zip", "Asha", 1, 11, 5, 18 * MB],
    ["onboarding-flow.fig", "Mei", 5, 15, 30, 7.4 * MB],
    ["team-offsite.jpg", undefined, 6, 13, 10, 3.1 * MB],
    ["budget-notes.docx", "Rahul", 8, 9, 45, 54 * KB],
  ];

  const folders: [string, number, string][] = [
    ["Logos", 24, "svg"],
    ["Presentations", 9, "pptx"],
    ["Research", 31, "pdf"],
    ["Exports", 112, "csv"],
  ];

  const items: DriveItem[] = [
    ...topLevel.map(([name, owner, days, hour, minute, size], i) => ({
      id: name,
      name,
      owner,
      size,
      folderPath: "/",
      modifiedAt: at(days, hour, minute),
      starred: i === 0,
    })),
    ...folders.flatMap(([folder, count, extension]) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${folder}-${i}`,
        name: `${folder.toLowerCase()}-${i + 1}.${extension}`,
        size: (40 + ((i * 97) % 900)) * KB,
        folderPath: `/${folder}`,
        modifiedAt: at(20 + i, 12, 0),
      }))
    ),
    {
      id: "trashed-draft",
      name: "old-draft.docx",
      size: 22 * KB,
      folderPath: "/",
      modifiedAt: at(12, 10, 0),
      trashed: true,
    },
  ];

  const pinned: PinnedFolder[] = [
    { path: "/Design Team", name: "Design Team", badge: 4 },
    { path: "/Q4 Planning", name: "Q4 Planning", badge: 2 },
    { path: "/Contracts", name: "Contracts" },
    { path: "/Photos", name: "Photos" },
    { path: "/Invoices", name: "Invoices" },
  ];

  return { items, pinned, folderPaths: folders.map(([name]) => `/${name}`) };
}
