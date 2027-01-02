// Ask HMRC about one message, write the answer down, and tell whoever sent it.
import { ask, tidy } from "./hmrcPost.js";

const WHAT: Record<string, string> = { fps: "the pay report", eps: "the employer report", nvr: "the National Insurance number check" };

// deno-lint-ignore no-explicit-any
export async function checkMessage(admin: any, m: any, bell: boolean) {
  const patch = await ask(m);
  if (!Object.keys(patch).length) return m;
  // Only one that is still open: a person may have settled it, or another check got there first.
  const { data: rows, error } = await admin.from("hmrc_messages").update(patch).eq("id", m.id).in("status", ["sending", "waiting"]).select("*");
  if (error) throw new Error(error.message);
  const now = rows?.[0];
  if (!now || now.status === "waiting" || now.status === "sending") return now || m;
  if (now.status !== "unsure") await tidy(now);
  if (bell && now.sent_by) {
    const test = now.mode === "live" ? "" : " This was a test, so nothing is recorded.";
    const title = now.status === "accepted" ? `HMRC accepted ${WHAT[now.kind]}` : now.status === "unsure" ? `HMRC has not answered about ${WHAT[now.kind]}` : `HMRC did not accept ${WHAT[now.kind]}`;
    // emailed_at is filled in so this stays on the bell and never goes out by email.
    await admin.from("notifications").insert({ recipient_id: now.sent_by, type: "system", title, body: `Open Payroll to see it.${test}`, entity_type: "payroll", emailed_at: new Date().toISOString() });
  }
  return now;
}
