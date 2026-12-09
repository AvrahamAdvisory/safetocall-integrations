/**
 * Normalizes a SafeToCall answer (schema safetocall/v0.2) and pulls out the three facts the service is built
 * around: recent code changes (upgrades), queued timelock/governance changes with their execution time, and who
 * can change the contract.
 *
 * Fail closed: an answer whose verdict is not exactly one of `no_flags_found | caution | stop` (including the old
 * word "safe"), whose `not_checked[]` is missing or empty, or whose token section says `no_flags_found` without
 * `token.checks_passed === true` gets `verdict: null` (treated like an unknown verdict by the guard).
 */

export const SCHEMA_VERSION = "safetocall/v0.2";
export const VERDICTS = ["no_flags_found", "caution", "stop"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const VERDICT_MEANING: Record<Verdict, string> = {
  no_flags_found:
    "None of the listed checks raised a warning signal. This is not an audit and does not cover phishing, malware or logic bugs; see not_checked.",
  caution: "At least one listed check raised a warning signal (see verdict_signals and reason).",
  stop: "A listed check found a strong warning signal: a code or control change queued to execute within 48 hours (or executable now), a code change in the last 24 hours, unverified source code on an upgradeable contract, or (tokens) a simulated sell or transfer that fails or is taxed heavily.",
};

export const MAX_EVIDENCE = 8;

export type BillingTier = "x402" | "free" | "internal";

/** Explorer link: `{label, what, url}` with `label === what` (the server sends both keys). */
export interface EvidenceLink {
  label: string;
  /** Same text as `label`; kept for clients written against answers that carried only `what`. */
  what: string;
  url: string;
}

export interface UnknownField {
  field: string;
  reason: string;
}

/** EIP-191 signature block, added last over everything else in the answer. */
export interface AnswerSignature {
  scheme: "EIP-191 personal_sign";
  /** Service address (also `GET /v1/signer`). */
  signer: string;
  /** Canonical JSON: {address, block, chain_id, response_sha256, schema, service, signed_at, verdict}. */
  message: string;
  signature: string;
  verify: string;
}

export interface TokenSection {
  is_erc20?: boolean;
  symbol?: string | null;
  name?: string | null;
  decimals?: number | null;
  /** True only if the simulation (+1 h, +7 d, other coinbase/gas price) passed, owner powers were ruled out and LP is burned/locked. */
  checks_passed: boolean;
  checks_not_passed: string[];
  [key: string]: unknown;
}

export interface CodeChangeHighlights {
  /** True when the address is a proxy whose implementation can be replaced (null: unknown). */
  upgradeable: boolean | null;
  proxy_pattern: string | null;
  implementation: string | null;
  /** Last code change seen: { kind: "upgrade" | "creation", tx, timestamp, ... } as returned. */
  last_code_change: Record<string, unknown> | null;
  code_age_days: number | null;
  code_changed_last_24h: boolean | null;
  upgraded_last_7d: boolean | null;
}

export interface QueuedChange {
  call: unknown;
  change_class: unknown;
  eta: unknown;
  eta_in_hours: unknown;
  eta_passed: unknown;
  timelock: unknown;
  timelock_kind: unknown;
  status: unknown;
  scheduled_tx: unknown;
}

export interface Highlights {
  code_changes: CodeChangeHighlights;
  /** From pending_changes.operations[]; null when the answer has no pending_changes section. */
  queued_changes: { operations: QueuedChange[]; timelock_radar_covers_chain: boolean | null } | null;
  /** Final holders of owner/upgrade power (control.authority_leaves[]); null when not determined. */
  who_can_change_it: Array<Record<string, unknown>> | null;
}

export interface SafeToCallAnswer {
  /** null = missing, unrecognized or malformed answer: callers must treat it as caution-or-worse (fail closed). */
  verdict: Verdict | null;
  /** Present only when the server sent an unrecognized verdict value (for example "safe"). */
  verdict_as_returned?: string;
  /** Present when the answer was rejected as malformed (for example an empty not_checked[]). */
  malformed?: string;
  verdict_meaning: string;
  reason: string | null;
  checked_at_block: number | null;
  highlights: Highlights;
  /** What this answer did NOT check; never empty in a well-formed answer. */
  not_checked: string[];
  verdict_signals: string[];
  unknowns: UnknownField[];
  evidence: EvidenceLink[];
  signature: AnswerSignature | null;
  schema?: string;
  token?: TokenSection | null;
  billing?: { tier: BillingTier; [key: string]: unknown };
  [key: string]: unknown;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Exact match only. Any other value (including the old word "safe") is unrecognized: verdict null. */
export function normalizeVerdict(raw: unknown): { verdict: Verdict | null; asReturned?: string } {
  if (typeof raw !== "string") return { verdict: null };
  if ((VERDICTS as readonly string[]).includes(raw)) return { verdict: raw as Verdict };
  return { verdict: null, asReturned: raw };
}

/** Returns why an answer is malformed (fail closed), or null when it is well formed. */
export function malformedReason(raw: Obj, verdict: Verdict | null): string | null {
  if (strings(raw.not_checked).length === 0) return "not_checked[] missing or empty (safetocall/v0.2 requires a non-empty list)";
  const token = obj(raw.token);
  if (verdict === "no_flags_found" && token && token.checks_passed !== true) {
    return "token answer says no_flags_found but token.checks_passed is not true";
  }
  return null;
}

/**
 * Evidence entries are `{label, what, url}` with `label === what`. `label` is read first, then `what` (answers made
 * before 2026-12-09 carry only `what`); the normalized entry carries both keys with the same text.
 */
export function normalizeEvidence(v: unknown): EvidenceLink[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((e) => obj(e))
    .filter((e): e is Obj => e !== null)
    .map((e) => {
      const label = str(e.label) ?? str(e.what) ?? "";
      return { label, what: label, url: str(e.url) ?? "" };
    })
    .slice(0, MAX_EVIDENCE);
}

/** Field paths: proxy, code_history, pending_changes.operations[], control.authority_leaves[]. Missing sections give null. */
export function extractHighlights(raw: Obj): Highlights {
  const proxy = obj(raw.proxy);
  const ch = obj(raw.code_history);
  const isProxy = bool(proxy?.is_proxy);
  const pattern = str(proxy?.pattern);
  const pend = obj(raw.pending_changes);
  const ops = Array.isArray(pend?.operations) ? (pend!.operations as unknown[]) : null;
  const control = obj(raw.control);
  const leaves = Array.isArray(control?.authority_leaves) ? (control!.authority_leaves as unknown[]) : null;
  return {
    code_changes: {
      upgradeable: isProxy === null ? null : isProxy && pattern !== "eip1167-minimal-clone",
      proxy_pattern: pattern,
      implementation: str(proxy?.implementation),
      last_code_change: obj(ch?.last_code_change),
      code_age_days: num(ch?.code_age_days),
      code_changed_last_24h: bool(ch?.code_changed_last_24h),
      upgraded_last_7d: bool(ch?.upgraded_last_7d),
    },
    queued_changes: ops
      ? {
          operations: ops.map((o) => {
            const op = obj(o) ?? {};
            return {
              call: op.call ?? null,
              change_class: op.change_class ?? null,
              eta: op.eta ?? null,
              eta_in_hours: op.eta_in_hours ?? null,
              eta_passed: op.eta_passed ?? null,
              timelock: op.timelock ?? null,
              timelock_kind: op.timelock_kind ?? null,
              status: op.status_at_radar_run ?? op.status ?? null,
              scheduled_tx: op.scheduled_tx ?? null,
            };
          }),
          timelock_radar_covers_chain: bool(pend?.radar_covers_chain),
        }
      : null,
    who_can_change_it: leaves
      ? leaves.map((l) => {
          const leaf = obj(l) ?? {};
          const out: Obj = { address: leaf.address ?? null, kind: leaf.kind ?? null };
          for (const k of ["single_key", "safe_threshold", "timelock_delay_seconds", "timelock_short_delay", "timelock_bypassable_by"]) {
            if (leaf[k] !== undefined) out[k] = leaf[k];
          }
          return out;
        })
      : null,
  };
}

/**
 * Puts the verdict, its meaning, reason, checked_at_block, the highlights, not_checked and unknowns first; every
 * other field of the answer (flags, token, billing, ...) follows unchanged.
 */
export function normalizeAnswer(raw: Obj): SafeToCallAnswer {
  const { verdict: recognized, asReturned } = normalizeVerdict(raw.verdict);
  const malformed = recognized === null ? null : malformedReason(raw, recognized);
  const verdict = malformed ? null : recognized;
  const rest: Obj = { ...raw };
  for (const k of ["verdict", "reason", "checked_at_block", "evidence", "not_checked", "verdict_signals", "unknowns", "signature"]) {
    delete rest[k];
  }
  const sig = obj(raw.signature);
  return {
    verdict,
    ...(asReturned !== undefined ? { verdict_as_returned: asReturned } : {}),
    ...(malformed ? { malformed } : {}),
    verdict_meaning: verdict
      ? VERDICT_MEANING[verdict]
      : malformed
        ? `answer malformed (${malformed}); treat as caution or worse`
        : "verdict missing or not recognized; treat as caution or worse",
    reason: str(raw.reason),
    checked_at_block: num(raw.checked_at_block),
    highlights: extractHighlights(raw),
    not_checked: strings(raw.not_checked),
    verdict_signals: strings(raw.verdict_signals),
    unknowns: Array.isArray(raw.unknowns) ? (raw.unknowns as UnknownField[]) : [],
    evidence: normalizeEvidence(raw.evidence),
    signature: sig ? (sig as unknown as AnswerSignature) : null,
    ...rest,
  };
}
