import type { Metadata } from "next";
import Link from "next/link";
import { ConfirmationButton } from "./confirmation-button";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Confirm MishBaby Picks", robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default function NewsletterConfirmationPage() {
  return <section className="mx-auto max-w-xl px-5 py-10 sm:py-14 text-[#063f5b]">
    <p className="text-sm font-bold uppercase tracking-wider text-[#009dcc]">MishBaby Picks</p>
    <h1 className="mt-3 font-display text-3xl font-semibold">Confirm your weekly picks</h1>
    <p className="mt-4 leading-7">Press the button to confirm that you want our weekly English newsletter with three curated products and one helpful guide. Opening this page alone does not subscribe you.</p>
    <p className="mt-3 text-sm leading-6">Newsletters measure opens and clicks. Unsubscribe anytime. <Link href="/privacy" className="underline">Privacy Policy</Link>.</p>
    <ConfirmationButton />
    <Link href="/" className="mt-6 inline-block text-sm font-bold text-[#009dcc] underline">Back to MishBaby</Link>
  </section>;
}
