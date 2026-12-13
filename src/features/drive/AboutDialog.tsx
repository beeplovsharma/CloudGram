import type { ReactNode } from "react";
import { ArrowUpRight, Bug, Cloud, CodeXml, ShieldCheck, Tag, UserRound } from "lucide-react";
import { Modal } from "./menus";

/** Who makes CloudGram. Edit here to change what About says. */
const AUTHOR = {
  name: "Beeplov Sharma",
  handle: "beeplovsharma",
  about: "I build CloudGram in the open, so your files can live in the Telegram account you already have.",
  profile: "https://github.com/beeplovsharma",
};
const REPO = "https://github.com/beeplovsharma/CloudGram";

export interface AboutDialogProps {
  open: boolean;
  onClose: () => void;
  /** The app's version, when known better than the build's (the desktop app's own). */
  version?: string | null;
}

/** About CloudGram: what it is, who makes it, and where to find the code and report problems. */
export function AboutDialog({ open, onClose, version }: AboutDialogProps) {
  return (
    <Modal open={open} onClose={onClose} title="About">
      <div className="mt-5 flex flex-col items-center text-center">
        <span className="cg-glow grid size-16 place-items-center rounded-[22px] bg-(--cg-accent) text-(--cg-on-accent)">
          <Cloud className="size-8" strokeWidth={2.1} />
        </span>
        <p className="mt-3.5 text-xl font-bold tracking-tight">CloudGram</p>
        <p className="mt-0.5 text-xs font-medium text-(--cg-muted)">Version {version || __APP_VERSION__}</p>
        <p className="mt-3 max-w-[30ch] text-sm text-(--cg-muted)">
          Unlimited cloud storage in your own Telegram account.
        </p>
      </div>

      <section aria-label="Made by" className="mt-5 rounded-[20px] bg-(--cg-field) p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-(--cg-hover) text-(--cg-accent-text)">
            <UserRound className="size-5" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-wide text-(--cg-faint) uppercase">Made by</p>
            <p className="truncate text-sm font-semibold">{AUTHOR.name}</p>
          </div>
          <a
            href={AUTHOR.profile}
            target="_blank"
            rel="noreferrer"
            className="ml-auto flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-xs font-semibold text-(--cg-accent-text) hover:bg-(--cg-hover)"
          >
            @{AUTHOR.handle}
            <ArrowUpRight className="size-3.5" strokeWidth={2} />
          </a>
        </div>
        <p className="mt-3 text-[13px] leading-5 text-(--cg-muted)">{AUTHOR.about}</p>
      </section>

      <nav aria-label="Links" className="mt-3 flex flex-col">
        <AboutLink href={REPO} icon={<CodeXml className="size-[17px]" strokeWidth={1.8} />}>
          Source code
        </AboutLink>
        <AboutLink href={`${REPO}/releases`} icon={<Tag className="size-[17px]" strokeWidth={1.8} />}>
          What’s new
        </AboutLink>
        <AboutLink href={`${REPO}/issues/new`} icon={<Bug className="size-[17px]" strokeWidth={1.8} />}>
          Report a problem
        </AboutLink>
      </nav>

      <p className="mt-3 flex gap-2.5 rounded-[16px] px-3 text-xs leading-[18px] text-(--cg-muted)">
        <ShieldCheck className="mt-px size-4 shrink-0 text-(--cg-accent-text)" strokeWidth={1.8} />
        <span>
          There’s no CloudGram server: your files go straight between this device and your Telegram account. CloudGram
          isn’t made by or affiliated with Telegram.
        </span>
      </p>

      <div className="mt-5 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="h-10 rounded-full px-5 text-sm font-semibold text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)"
        >
          Close
        </button>
      </div>
    </Modal>
  );
}

function AboutLink({ href, icon, children }: { href: string; icon: ReactNode; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="flex h-11 items-center gap-3.5 rounded-full px-3.5 text-sm font-medium hover:bg-(--cg-hover)"
    >
      <span className="text-(--cg-muted)">{icon}</span>
      {children}
      <ArrowUpRight className="ml-auto size-4 text-(--cg-faint)" strokeWidth={1.8} />
    </a>
  );
}
