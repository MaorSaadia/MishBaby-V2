"use client";
import { useState } from "react";
import { validNewsletterToken } from "@/lib/newsletter-validation";

export function ConfirmationButton() {
  const [pending, setPending] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  async function confirm() {
    if (pending || confirmed) return;
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (!validNewsletterToken(token)) { setMessage("This confirmation link is invalid. Request a new one from the signup form."); return; }
    setPending(true);
    try {
      const response = await fetch("/api/newsletter/confirm", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      const result = await response.json();
      setMessage(result.message);
      if (response.ok) {
        setConfirmed(true);
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch { setMessage("Confirmation is temporarily unavailable. Please try again."); }
    finally { setPending(false); }
  }
  return <div className="mt-6">
    {!confirmed && <button onClick={confirm} disabled={pending} className="min-h-12 rounded-full bg-[#007e9c] px-6 font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#009dcc] disabled:opacity-60">{pending ? "Confirming…" : "Confirm my subscription"}</button>}
    <p role="status" className="mt-4 text-sm leading-6">{message}</p>
  </div>;
}
