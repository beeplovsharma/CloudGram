/**
 * Makes Back go back inside the app: Android's back button and gesture, the
 * browser's back button and the mouse's back button.
 *
 * Each place in the drive (a folder, a section) gets a history entry, and so
 * does each layer opened over it (the photo and video viewer, the phone
 * menu, a dialog, a selection). Back closes the top layer, then returns to
 * the previous place, and only leaves the app from where it started. On
 * Android the app's webview steps back through this history itself, closing
 * the app once there's none left.
 */
import { useEffect, useRef } from "react";

export interface BackLayer {
  id: string;
  open: boolean;
  close: () => void;
  /** Cleared by moving to another place (a selection): left out of the new place's entry. */
  resetsOnNav?: boolean;
}

interface Entry<N> {
  cloudgram: true;
  nav: N;
  /** The layers open in this entry, bottom first. */
  layers: string[];
}

function isEntry<N>(state: unknown): state is Entry<N> {
  return typeof state === "object" && state !== null && (state as Entry<N>).cloudgram === true;
}

export function useBackNavigation<N>(nav: N, applyNav: (nav: N) => void, layers: BackLayer[]): void {
  const navKey = JSON.stringify(nav);
  const open = layers.filter((layer) => layer.open).map((layer) => layer.id);
  const openKey = open.join(",");
  /** The entry on top of the history, as last written or returned to. */
  const top = useRef<Entry<N> | null>(null);
  /** Back or forward is being applied: what changes now came from the history, not the user. */
  const restoring = useRef(false);
  const latest = useRef({ applyNav, layers });
  latest.current = { applyNav, layers };
  /** What's on screen now, for the history listener. */
  const navKeyRef = useRef(navKey);
  navKeyRef.current = navKey;
  const openKeyRef = useRef(openKey);
  openKeyRef.current = openKey;

  useEffect(() => {
    const previous = top.current;
    const navChanged = previous !== null && JSON.stringify(previous.nav) !== navKey;
    const resets = new Set(latest.current.layers.filter((layer) => layer.resetsOnNav).map((layer) => layer.id));
    const entry: Entry<N> = {
      cloudgram: true,
      nav: JSON.parse(navKey) as N,
      // A new place starts without what it clears, even while that's still on its way out.
      layers: (openKey ? openKey.split(",") : []).filter((id) => !(navChanged && resets.has(id))),
    };
    if (!previous) {
      // Where the app starts: the entry Back finally leaves from.
      history.replaceState(entry, "");
      top.current = entry;
      return;
    }
    if (restoring.current) {
      restoring.current = false;
      return;
    }
    const opened = entry.layers.some((id) => !previous.layers.includes(id));
    const closed = previous.layers.some((id) => !entry.layers.includes(id));
    if (navChanged) {
      // Moving on from a layer closed by the move itself (a selection cleared
      // by opening a folder, say) takes its entry's place, so Back doesn't
      // land on it with nothing to close.
      if (closed && !opened) history.replaceState(entry, "");
      else history.pushState(entry, "");
      top.current = entry;
    } else if (opened) {
      history.pushState(entry, "");
      top.current = entry;
    } else if (closed) {
      // Closed on screen (✕, Esc, a tap outside): drop its entry, as Back would have.
      restoring.current = true;
      history.back();
    }
  }, [navKey, openKey]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      if (!isEntry<N>(event.state)) return;
      const entry = event.state;
      top.current = entry;
      restoring.current = true;
      const { applyNav, layers } = latest.current;
      // Layers this entry doesn't have are closed; ones it has but aren't open stay shut.
      for (const layer of layers) if (layer.open && !entry.layers.includes(layer.id)) layer.close();
      applyNav(entry.nav);
      // Nothing changed on screen (Back after a ✕ already closed it): no render to clear the flag.
      queueMicrotask(() => {
        if (restoring.current && JSON.stringify(entry.nav) === navKeyRef.current && openKeyRef.current === entry.layers.join(",")) {
          restoring.current = false;
        }
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
}
