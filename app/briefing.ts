// The Briefing (src/briefing.ts): the conclusions worth the owner's reading, oldest first, read from where they left off.
import { isRead, type MessageReadState } from "./read";

export type BriefTag = "asked" | "decide" | "flag";
export type Brief = { tag: BriefTag; reason?: "risk" | "milestone" | "blocker"; why?: string; agent?: string };
type Ev = { id: string; ts: string; kind: string; text: string; from?: string; thread?: boolean; brief?: Brief };

/** Every event in the Briefing, oldest first. */
export const briefItems = <T extends Ev>(events: T[]): T[] => events.filter((e) => !!e.brief && !e.thread).sort((a, b) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);

export const briefUnread = <T extends Ev>(items: T[], state: MessageReadState): T[] => items.filter((e) => !isRead(e, state));

/** Where reading resumes: the first unread item; with none, the item read last (`cursor`), else the newest. */
export function briefStart(items: Ev[], state: MessageReadState, cursor?: string | null): number {
  const first = items.findIndex((e) => !isRead(e, state));
  if (first >= 0) return first;
  const at = cursor ? items.findIndex((e) => e.id === cursor) : -1;
  return at >= 0 ? at : Math.max(0, items.length - 1);
}

/** The label each item carries. */
export function briefLabel(b: Brief, L: (en: string, zh: string) => string): string {
  if (b.tag === "asked") return L("You asked", "你问的");
  if (b.tag === "decide") return L("Your call", "待你决定");
  return b.reason === "risk" ? L("Risk", "风险") : b.reason === "milestone" ? L("Milestone", "里程碑") : L("Blocked", "受阻");
}
