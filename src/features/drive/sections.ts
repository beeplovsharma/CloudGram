import { Archive, Clock, Folder, LockKeyhole, Star, Trash2, Users, type LucideIcon } from "lucide-react";
import type { Section } from "@/core/drive/types";

export const SECTIONS: { id: Section; label: string; icon: LucideIcon }[] = [
  { id: "my-files", label: "My Drive", icon: Folder },
  { id: "shared", label: "Shared", icon: Users },
  { id: "recent", label: "Recent", icon: Clock },
  { id: "starred", label: "Starred", icon: Star },
  { id: "vault", label: "Vault", icon: LockKeyhole },
  { id: "archive", label: "Archive", icon: Archive },
  { id: "trash", label: "Trash", icon: Trash2 },
];

export const sectionLabel = (id: Section) => SECTIONS.find((s) => s.id === id)!.label;
