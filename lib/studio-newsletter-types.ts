export type NewsletterIssue = {
  subject: string;
  previewText: string;
  intro: string;
  products: { id: string; note: string }[];
  guideId: string;
};

export type SavedNewsletterIssue = NewsletterIssue & { id: string; revision: string };
export type NewsletterTemplate = "latest" | "random";
export type NewsletterCatalog = {
  products: { id: string; name: string; slug: string; image: string }[];
  guides: { id: string; title: string; slug: string; description: string }[];
};

export const emptyNewsletterIssue: NewsletterIssue = {
  subject: "", previewText: "", intro: "", products: [{ id: "", note: "" }], guideId: "",
};
