"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useStudioSessionToken } from "@/sanity/lib/use-studio-session-token";
import { emptyNewsletterIssue, type NewsletterCatalog, type NewsletterIssue, type NewsletterTemplate, type SavedNewsletterIssue } from "@/lib/studio-newsletter-types";
import styles from "./newsletter-tool.module.css";

type CatalogResponse = { catalog: NewsletterCatalog; drafts: { id: string; subject: string }[] };
type Review = { reviewId: string; count: number; sender: string; subject: string };
type Status = { state: string; broadcastId?: string | null; providerStatus?: string | null };

async function request<T>(token: string, data: object): Promise<T> {
  const response = await fetch("/api/studio/newsletter", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The newsletter request failed.");
  return result as T;
}

const { control: input, button, primary, quiet } = styles;
const initialStatus: Status = { state: "draft" };
const templates = [
  { id: "latest", name: "Latest additions", description: "Start your weekly issue with the six newest products on MishBaby." },
  { id: "random", name: "Random picks", description: "Draw six different products from across the catalog." },
] as const;

export function NewsletterTool() {
  const token = useStudioSessionToken();
  const [sessionCatalog, setSessionCatalog] = useState<{ token: string; response: CatalogResponse }>();
  const catalog = sessionCatalog?.token === token ? sessionCatalog?.response : undefined;
  const [issue, setIssue] = useState<NewsletterIssue>(emptyNewsletterIssue);
  const [saved, setSaved] = useState<SavedNewsletterIssue>();
  const [status, setStatus] = useState<Status>(initialStatus);
  const [dirty, setDirty] = useState(true);
  const [pendingAction, setPendingAction] = useState<string>();
  const busy = Boolean(pendingAction);
  const [html, setHtml] = useState("");
  const [previewWidth, setPreviewWidth] = useState<"desktop" | "mobile">("desktop");
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const [review, setReview] = useState<Review>();
  const [notice, setNotice] = useState<{ text: string; error?: boolean; template?: boolean }>();

  useEffect(() => {
    if (!token) return;
    let active = true;
    request<CatalogResponse>(token, { action: "catalog" }).then((result) => {
      if (active) setSessionCatalog({ token, response: result });
    }).catch((error: Error) => {
      if (active) setNotice({ text: error.message, error: true });
    });
    return () => { active = false; };
  }, [token]);

  const locked = status.state !== "draft";
  const ready = Boolean(saved && !dirty && !busy && !locked);
  const stateLabel = locked ? (status.providerStatus ?? status.state).replaceAll("_", " ") : dirty ? "Unsaved changes" : "Draft saved";

  useEffect(() => {
    if (html) previewHeading.current?.focus();
  }, [html]);

  useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  function change(next: NewsletterIssue) {
    setIssue(next);
    setDirty(true);
    setReview(undefined);
    setHtml("");
  }

  function startDraft(next: NewsletterIssue) {
    change(next);
    setSaved(undefined);
    setStatus(initialStatus);
    setNotice(undefined);
  }

  async function loadTemplate(template: NewsletterTemplate) {
    if (!token || busy || !canSwitchIssue()) return;
    setPendingAction(template);
    setNotice(undefined);
    try {
      const result = await request<{ issue: NewsletterIssue; catalog: NewsletterCatalog }>(token, { action: "template", template });
      setSessionCatalog((previous) => previous?.token === token ? {
        token, response: { ...previous.response, catalog: result.catalog },
      } : previous);
      startDraft(result.issue);
      setNotice({ text: `Template loaded with ${result.issue.products.length} ${result.issue.products.length === 1 ? "product" : "products"}. Review the draft below, then save it.`, template: true });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "The template could not be loaded.", error: true, template: true });
    } finally {
      setPendingAction(undefined);
    }
  }

  async function perform(action: string, selectedId?: string) {
    if (!token || busy) return;
    setPendingAction(action);
    setNotice(undefined);
    try {
      const known = { id: saved?.id, revision: saved?.revision };
      if (action === "save" || action === "load") {
        const result = await request<{ issue: SavedNewsletterIssue; state?: string }>(token, action === "save"
          ? { ...issue, ...known, action }
          : { action, id: selectedId });
        setSaved(result.issue);
        setIssue(result.issue);
        setStatus({ state: result.state ?? "draft" });
        setDirty(false);
        setReview(undefined);
        setHtml("");
        if (action === "save") {
          setSessionCatalog((previous) => previous?.token === token ? {
            token, response: { ...previous.response, drafts: [
              { id: result.issue.id, subject: result.issue.subject }, ...previous.response.drafts.filter(({ id }) => id !== result.issue.id),
            ] },
          } : previous);
          setNotice({ text: "Draft saved." });
        }
      } else if (action === "preview") {
        setHtml((await request<{ html: string }>(token, { ...known, action })).html);
      } else if (action === "test") {
        await request(token, { ...known, action });
        setReview(undefined);
        setNotice({ text: "Resend accepted the test email. Check your configured owner inbox." });
      } else if (action === "review") {
        setReview(undefined);
        setReview(await request<Review>(token, { ...known, action }));
      } else if (action === "send" || action === "status") {
        setStatus(await request<Status>(token, { ...known, action, reviewId: review?.reviewId }));
        if (action === "send") {
          setReview(undefined);
          setNotice({ text: "Resend accepted the broadcast. Refresh status to follow delivery." });
        }
      }
    } catch (error) {
      if (action === "send") {
        setReview(undefined);
        try { setStatus(await request<Status>(token, { action: "status", id: saved?.id })); }
        catch { setStatus({ state: "uncertain" }); }
      }
      setNotice({ text: error instanceof Error ? error.message : "The request failed.", error: true });
    } finally {
      setPendingAction(undefined);
    }
  }

  function updateProduct(index: number, patch: Partial<NewsletterIssue["products"][number]>) {
    change({ ...issue, products: issue.products.map((product, position) => position === index ? { ...product, ...patch } : product) });
  }

  function moveProduct(index: number, direction: number) {
    const products = [...issue.products];
    const next = index + direction;
    [products[index], products[next]] = [products[next], products[index]];
    change({ ...issue, products });
  }

  function canSwitchIssue() {
    const started = issue.subject || issue.previewText || issue.intro || issue.guideId || issue.products.some(({ id, note }) => id || note);
    return !dirty || (!saved && !started) || window.confirm("Discard unsaved changes to this issue?");
  }

  return <main className={styles.workspace}>
    <div className={styles.shell}>
      <header className={styles.hero}>
        <div>
          <h1>MishBaby Picks</h1>
          <p>Compose, preview, and send your newsletter.</p>
        </div>
        {token && catalog && <button className={`${button} ${styles.heroButton}`} disabled={busy} onClick={() => { if (canSwitchIssue()) startDraft(emptyNewsletterIssue); }}>+ New issue</button>}
      </header>
      {notice && !catalog && <p className={`${styles.notice} ${notice.error ? styles.error : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {!token && <p className={styles.notice}>{token === undefined ? "Checking Studio session…" : "Sign in to Studio to continue."}</p>}
      {token && !catalog && !notice && <p className={styles.notice} role="status">Loading newsletter issues…</p>}
      {token && catalog && <>
        <section className={styles.panel} aria-labelledby="newsletter-templates">
          <div className={styles.panelHeading}>
            <h2 id="newsletter-templates">Start from a template</h2>
            <p>Fill a new draft with ready-to-edit copy and up to six published products.</p>
          </div>
          <div className={styles.templateGrid}>
            {templates.map(({ id, name, description }) => <button className={`${button} ${styles.templateCard}`} key={id} disabled={busy} onClick={() => void loadTemplate(id)}>
              <strong>{pendingAction === id ? "Loading products…" : name}</strong>
              <span>{description}</span>
            </button>)}
          </div>
          {notice?.template && <p className={`${styles.templateNotice} ${notice.error ? styles.error : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
        </section>
        <div className={`${styles.panel} ${styles.issuePicker}`}>
          <div className={styles.field}>
            <label htmlFor="newsletter-saved-issue">Saved issues</label>
            <select id="newsletter-saved-issue" className={input} value={saved?.id ?? ""} disabled={busy || !catalog.drafts.length} onChange={(event) => {
              if (event.target.value && canSwitchIssue()) void perform("load", event.target.value);
            }}>
              <option value="" disabled>{catalog.drafts.length ? "Open a saved issue" : "No saved issues yet"}</option>
              {catalog.drafts.map((draft) => <option key={draft.id} value={draft.id}>{draft.subject || "Untitled issue"}</option>)}
            </select>
          </div>
          <button className={button} disabled={busy || !saved} onClick={() => startDraft({ subject: issue.subject, previewText: issue.previewText, intro: issue.intro, products: issue.products, guideId: issue.guideId })}>Duplicate issue</button>
        </div>

        <div className={styles.columns} aria-busy={busy}>
          <fieldset className={styles.editor} disabled={busy || locked} aria-label="Issue content">
            <section className={styles.panel} aria-labelledby="newsletter-message">
              <div className={styles.panelHeading}><h2 id="newsletter-message">Email message</h2><p>What subscribers see in their inbox and at the top of the email.</p></div>
              <div className={styles.formStack}>
                <label className={styles.field}>Subject<input className={input} placeholder="e.g. Three little finds for bath time" maxLength={120} value={issue.subject} onChange={(event) => change({ ...issue, subject: event.target.value })} /></label>
                <label className={styles.field}>Inbox preview text<input className={input} placeholder="A short line that goes with the subject" maxLength={160} value={issue.previewText} onChange={(event) => change({ ...issue, previewText: event.target.value })} /></label>
                <label className={styles.field}>Introduction<textarea className={input} placeholder="Welcome readers and introduce this week’s picks…" rows={4} maxLength={2000} value={issue.intro} onChange={(event) => change({ ...issue, intro: event.target.value })} /></label>
              </div>
            </section>
            <section className={styles.panel} aria-labelledby="newsletter-products">
              <div className={styles.sectionHeading}>
                <div className={styles.panelHeading}><h2 id="newsletter-products">Product picks</h2><p>Choose up to six products in the order they’ll appear.</p></div>
                <span className={styles.badge}>{issue.products.filter(({ id }) => id).length} selected</span>
              </div>
              <div className={styles.formStack}>
                {issue.products.map((product, index) => {
                  const item = catalog.catalog.products.find(({ id }) => id === product.id);
                  return <div className={styles.product} key={index}>
                    <div className={styles.productRow}>
                      {item && /^https:\/\/cdn\.sanity\.io\/images\//.test(item.image) && <Image className={styles.thumbnail} src={item.image} alt="" width={48} height={48} unoptimized />}
                      <div className={styles.field}>
                        <label htmlFor={`newsletter-product-${index}`}>Product {index + 1}</label>
                        <select id={`newsletter-product-${index}`} className={input} value={product.id} onChange={(event) => updateProduct(index, { id: event.target.value })}>
                          <option value="">Select a published product</option>
                          {product.id && !item && <option value={product.id}>Unavailable product</option>}
                          {catalog.catalog.products.map(({ id, name }) => <option key={id} value={id} disabled={issue.products.some((row, position) => row.id === id && position !== index)}>{name}</option>)}
                        </select>
                      </div>
                    </div>
                    <label className={styles.field}>
                      <span>Product note <span className={styles.optional}>Optional</span></span>
                      <textarea className={input} placeholder="What makes this pick worth a look?" rows={2} maxLength={500} value={product.note} onChange={(event) => updateProduct(index, { note: event.target.value })} />
                    </label>
                    {issue.products.length > 1 && <div className={styles.row}>
                      <button className={`${button} ${quiet}`} disabled={index === 0} aria-label={`Move product ${index + 1} up`} onClick={() => moveProduct(index, -1)}>↑ Move up</button>
                      <button className={`${button} ${quiet}`} disabled={index === issue.products.length - 1} aria-label={`Move product ${index + 1} down`} onClick={() => moveProduct(index, 1)}>↓ Move down</button>
                      <button className={`${button} ${quiet}`} aria-label={`Remove product ${index + 1}`} onClick={() => change({ ...issue, products: issue.products.filter((_, position) => position !== index) })}>Remove</button>
                    </div>}
                  </div>;
                })}
                <button className={`${button} ${styles.addProduct}`} disabled={issue.products.length >= 6} onClick={() => change({ ...issue, products: [...issue.products, { id: "", note: "" }] })}>+ Add product</button>
              </div>
            </section>
            <section className={styles.panel} aria-labelledby="newsletter-guide">
              <div className={styles.panelHeading}><h2 id="newsletter-guide">Featured guide <span className={styles.optional}>Optional</span></h2></div>
              <select className={input} aria-labelledby="newsletter-guide" value={issue.guideId} onChange={(event) => change({ ...issue, guideId: event.target.value })}>
                <option value="">No guide</option>
                {issue.guideId && !catalog.catalog.guides.some(({ id }) => id === issue.guideId) && <option value={issue.guideId}>Unavailable guide</option>}
                {catalog.catalog.guides.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
              </select>
            </section>
          </fieldset>

          <aside className={styles.sidebar} aria-label="Newsletter workflow">
            {notice && !notice.template && <p className={`${styles.notice} ${notice.error ? styles.error : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
            <section className={styles.panel} aria-labelledby="newsletter-delivery">
              <div className={styles.sectionHeading}>
                <h2 id="newsletter-delivery">Send checklist</h2>
                <span className={styles.badge} role="status">{stateLabel}</span>
              </div>
              {!locked && <div className={styles.workflow}>
                <button className={`${button} ${primary}`} disabled={busy || !dirty} onClick={() => void perform("save")}>{pendingAction === "save" ? "Saving…" : "Save draft"}</button>
                <p className={styles.hint}>{dirty ? "Save your edits to preview or test this issue." : "Open the email preview, then check a test in your inbox."}</p>
                <button className={button} disabled={!saved || dirty || busy} onClick={() => void perform("preview")}>{pendingAction === "preview" ? "Rendering…" : "Preview email"}</button>
                <button className={button} disabled={!ready} onClick={() => void perform("test")}>{pendingAction === "test" ? "Sending test…" : "Send inbox test"}</button>
                <button className={button} disabled={!ready} onClick={() => void perform("review")}>{pendingAction === "review" ? "Checking recipients…" : "Review recipients"}</button>
                <p className={styles.hint}>A test of the current draft is required before sending to MishBaby Updates.</p>
              </div>}
              {locked && <div className={styles.workflow}>
                <button className={button} disabled={!saved || dirty || busy} onClick={() => void perform("preview")}>Preview email</button>
                <button className={button} disabled={busy || !saved} onClick={() => void perform("status")}>{pendingAction === "status" ? "Checking…" : "Refresh status"}</button>
                {status.broadcastId && <a className={styles.link} href={`https://resend.com/broadcasts/${encodeURIComponent(status.broadcastId)}`} target="_blank" rel="noreferrer">View broadcast in Resend ↗</a>}
              </div>}
            </section>
            {review && <section className={`${styles.panel} ${styles.review}`} aria-labelledby="newsletter-review">
              <h2 id="newsletter-review" ref={reviewHeading} tabIndex={-1}>Review broadcast</h2>
              <strong>{review.count} eligible {review.count === 1 ? "subscriber" : "subscribers"}</strong>
              <dl><div><dt>Audience</dt><dd>MishBaby Updates</dd></div><div><dt>Subject</dt><dd>{review.subject}</dd></div><div><dt>From</dt><dd>{review.sender}</dd></div></dl>
              <button className={`${button} ${primary}`} disabled={!ready} onClick={() => void perform("send")}>{pendingAction === "send" ? "Submitting to Resend…" : `Send to ${review.count} ${review.count === 1 ? "subscriber" : "subscribers"}`}</button>
              <button className={`${button} ${quiet}`} disabled={busy} onClick={() => setReview(undefined)}>Cancel review</button>
            </section>}
          </aside>
        </div>
        {html && <section className={`${styles.panel} ${styles.preview}`}>
          <div className={styles.sectionHeading}>
            <h2 ref={previewHeading} tabIndex={-1}>Email preview</h2>
            <div className={styles.row} role="group" aria-label="Preview size">
              <button className={button} aria-pressed={previewWidth === "desktop"} onClick={() => setPreviewWidth("desktop")}>Desktop</button>
              <button className={button} aria-pressed={previewWidth === "mobile"} onClick={() => setPreviewWidth("mobile")}>Mobile</button>
            </div>
          </div>
          <div className={styles.previewStage}><iframe className={styles.previewFrame} data-size={previewWidth} title="Newsletter preview" sandbox="" srcDoc={html} /></div>
        </section>}
      </>}
    </div>
  </main>;
}
