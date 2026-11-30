"use client";
import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { usePathname } from "next/navigation";

export function NewsletterSignup({ compact = false, enabled }: { compact?: boolean; enabled: boolean }) {
  const id = useId();
  const pathname = usePathname();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);
  if (pathname.startsWith("/newsletter")) return null;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setPending(true); setMessage("");
    try {
      const response = await fetch("/api/newsletter/subscribe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: data.get("email"), consent: data.get("consent") === "yes", website: data.get("website") }),
      });
      const result = await response.json();
      setMessage(result.message || "Please try again later.");
      if (response.ok) { setSuccess(true); form.reset(); }
    } catch { setMessage("Signup is temporarily unavailable. Please try again later."); }
    finally { setPending(false); }
  }
  return (
    <div className={compact ? "" : "rounded-3xl border border-[#009dcc]/20 bg-[#e8f8fc] p-5 sm:p-8"}>
      <h2 className={`${compact ? "text-lg" : "font-display text-3xl"} font-bold text-[#063f5b]`}>MishBaby Picks</h2>
      <p className="mt-2 text-sm leading-6 text-[#063f5b]/70">Three thoughtful products. One helpful guide. Once a week.</p>
      {!enabled ? <p className="mt-3 text-sm text-[#063f5b]/70">Newsletter signup is coming soon.</p> : success ? (
        <p className="mt-4 text-sm leading-6 text-[#063f5b]" role="status">{message}</p>
      ) : (
        <form onSubmit={submit} className="mt-4">
          <label htmlFor={`${id}-email`} className="text-sm font-semibold text-[#063f5b]">Email address</label>
          <div className={`mt-2 flex gap-2 ${compact ? "flex-col" : "flex-col sm:flex-row"}`}>
            <input id={`${id}-email`} name="email" type="email" autoComplete="email" required maxLength={254}
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-[#063f5b]/20 bg-white px-3 text-base text-[#063f5b] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#009dcc]" />
            <button disabled={pending} className="min-h-11 rounded-xl bg-[#007e9c] px-5 text-sm font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#009dcc] disabled:opacity-60">{pending ? "Sending…" : "Join the weekly picks"}</button>
          </div>
          <div className="absolute -left-[10000px]" aria-hidden="true">
            <label htmlFor={`${id}-website`}>Leave this empty</label>
            <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" />
          </div>
          <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-[#063f5b]/75">
            <input name="consent" type="checkbox" value="yes" required className="mt-1 size-4 shrink-0 accent-[#007e9c]" />
            <span>I agree to receive weekly MishBaby Picks. Emails measure opens and clicks. Unsubscribe anytime. Read our <Link href="/privacy" className="underline">Privacy Policy</Link>.</span>
          </label>
          <p role="status" className="mt-2 text-sm leading-5 text-[#063f5b]">{message}</p>
          <p className="mt-2 text-xs text-[#063f5b]/65">No account needed. Confirm by email before joining.</p>
        </form>
      )}
    </div>
  );
}
