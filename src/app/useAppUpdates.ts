/**
 * Keeps the desktop app up to date: looks for a new version a few seconds
 * after starting and every few hours after, and on request. Outside the
 * desktop app it does nothing and returns null.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { appVersion, canUpdate, checkForUpdate, type AvailableUpdate } from "@/adapters/browser/appUpdater";

const FIRST_CHECK_MS = 5_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export interface AppUpdates {
  /** This version, as "0.1.0". */
  version: string | null;
  /** A newer version ready to install, until it's dismissed. */
  available: AvailableUpdate | null;
  checking: boolean;
  /** 0–1 while installing; null for an unknown size. Undefined when not installing. */
  progress: number | null | undefined;
  /** What went wrong with the last check or install. */
  error: string | null;
  /** The last check the user asked for found nothing newer. */
  upToDate: boolean;
  check: () => void;
  install: () => void;
  dismiss: () => void;
}

export function useAppUpdates(): AppUpdates | null {
  const enabled = canUpdate();
  const [version, setVersion] = useState<string | null>(null);
  const [available, setAvailable] = useState<AvailableUpdate | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [upToDate, setUpToDate] = useState(false);
  /** Versions the user said "Later" to: not offered again this session. */
  const dismissed = useRef(new Set<string>());

  const run = useCallback(async (asked: boolean) => {
    setChecking(true);
    setError(null);
    setUpToDate(false);
    try {
      const found = await checkForUpdate();
      if (found && (asked || !dismissed.current.has(found.version))) setAvailable(found);
      if (!found && asked) setUpToDate(true);
    } catch (problem) {
      // Quiet when checking on its own, such as while offline.
      if (asked) setError(problem instanceof Error ? problem.message : "Couldn’t check for updates.");
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void appVersion().then(setVersion);
    const first = setTimeout(() => void run(false), FIRST_CHECK_MS);
    const every = setInterval(() => void run(false), CHECK_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [enabled, run]);

  useEffect(() => {
    if (!upToDate) return;
    const timer = setTimeout(() => setUpToDate(false), 4000);
    return () => clearTimeout(timer);
  }, [upToDate]);

  if (!enabled) return null;
  return {
    version,
    available,
    checking,
    progress,
    error,
    upToDate,
    check: () => void run(true),
    install: () => {
      if (!available) return;
      setError(null);
      setProgress(null);
      available.install(setProgress).catch((problem) => {
        setProgress(undefined);
        setError(problem instanceof Error ? problem.message : "The update couldn’t be installed.");
      });
    },
    dismiss: () => {
      if (available) dismissed.current.add(available.version);
      setAvailable(null);
      setError(null);
    },
  };
}
