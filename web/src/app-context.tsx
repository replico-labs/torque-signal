import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { explain, type Session } from "./chain";

export interface AppState { session: Session | null; token: Address; connect: () => Promise<Session | null>; disconnect: () => Promise<void> }
export const AppContext = createContext<AppState>(null!);
export const useApp = () => useContext(AppContext);

/** Runs a multi-step action, reporting the current step and any failure. */
export function useAction() {
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (work: (step: (s: string) => void) => Promise<void>) => {
    setError(null);
    setStep("Working…");
    try {
      await work(setStep);
      return true;
    } catch (e) {
      console.error(e, e instanceof Error && e.cause ? e.cause : "");
      setError(explain(e));
      return false;
    } finally {
      setStep(null);
    }
  }, []);
  const clear = useCallback(() => setError(null), []);
  return { busy: step !== null, step, error, run, clear };
}
export type Action = ReturnType<typeof useAction>;

export function Status({ action }: { action: Action }) {
  return (
    <div className="status" aria-live="polite">
      {action.step && <p className="step">{action.step}</p>}
      {action.error && <p className="error">{action.error}</p>}
    </div>
  );
}

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export const when = (t: number) =>
  new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function until(t: number, now: number): string {
  const s = Math.max(0, t - now);
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (s >= 172800) return unit(Math.floor(s / 86400), "day");
  if (s >= 7200) return unit(Math.floor(s / 3600), "hour");
  return unit(Math.max(1, Math.ceil(s / 60)), "minute");
}
