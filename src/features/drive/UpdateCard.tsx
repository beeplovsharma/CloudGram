/**
 * The desktop app's update offer: a card at the bottom left saying a new
 * version is out, with Update and Later; then the download's progress, after
 * which the app restarts into the new version.
 */
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Download, Sparkles, X } from "lucide-react";
import { POP } from "../motion";

export interface UpdateCardProps {
  /** The new version, while one is on offer. */
  version: string | null;
  /** 0–1 while installing, null for an unknown size; undefined before. */
  progress: number | null | undefined;
  error: string | null;
  onInstall: () => void;
  onDismiss: () => void;
}

export function UpdateCard({ version, progress, error, onInstall, onDismiss }: UpdateCardProps) {
  const installing = progress !== undefined;
  return (
    <AnimatePresence>
      {version && (
        <m.div
          key="update"
          role="status"
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.98 }}
          transition={POP}
          className="cg-panel cg-menu fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-4 z-40 w-[min(340px,calc(100vw-2rem))] rounded-3xl p-4"
        >
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-(--cg-accent-soft) text-(--cg-accent-text)">
              <Sparkles className="size-[18px]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">CloudGram {version} is available</p>
              <p className="mt-0.5 text-xs text-(--cg-muted)">
                {installing
                  ? progress === null
                    ? "Downloading the update…"
                    : progress >= 1
                      ? "Installing… CloudGram restarts in a moment."
                      : `Downloading the update… ${Math.round(progress * 100)}%`
                  : "Your files stay as they are. The app restarts to finish."}
              </p>
              {error && <p className="mt-1.5 text-xs text-(--cg-danger)">{error}</p>}
            </div>
            {!installing && (
              <button
                type="button"
                aria-label="Later"
                onClick={onDismiss}
                className="-mt-1 -mr-1 grid size-8 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)"
              >
                <X className="size-4" />
              </button>
            )}
          </div>

          {installing ? (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-(--cg-field)">
              <div
                className={`h-full rounded-full bg-(--cg-accent) transition-[width] duration-300 ${progress === null ? "w-1/3 animate-pulse" : ""}`}
                style={progress === null ? undefined : { width: `${Math.round(progress * 100)}%` }}
              />
            </div>
          ) : (
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={onDismiss} className="h-9 rounded-full px-4 text-sm font-semibold text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)">
                Later
              </button>
              <button
                type="button"
                onClick={onInstall}
                className="flex h-9 items-center gap-2 rounded-full bg-(--cg-accent) px-4 text-sm font-semibold text-(--cg-on-accent) hover:brightness-105"
              >
                {!error && <Download className="size-4" />}
                {error ? "Try again" : "Update and restart"}
              </button>
            </div>
          )}
        </m.div>
      )}
    </AnimatePresence>
  );
}
