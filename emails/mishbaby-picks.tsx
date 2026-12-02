import type { CSSProperties } from "react";
import { Body, Button, Container, Head, Heading, Html, Img, Link, Preview, Section, Text } from "react-email";
import type { NewsletterCatalog, NewsletterIssue } from "@/lib/studio-newsletter-types";

const ink = "#153c48";
const teal = "#075e68";
const copy: CSSProperties = { fontSize: 16, lineHeight: "25px", color: "#435e67", margin: "0 0 16px", whiteSpace: "pre-line" };
const label: CSSProperties = { fontSize: 12, letterSpacing: "1.6px", textTransform: "uppercase", fontWeight: 700, color: teal };
const title: CSSProperties = { fontFamily: "Georgia, serif", fontSize: 25, lineHeight: "31px", color: ink, margin: "0 0 12px" };
const foot: CSSProperties = { fontSize: 12, lineHeight: "19px", color: "#435e67", margin: "0 0 12px" };

export const broadcastUnsubscribeUrl = "{{{RESEND_UNSUBSCRIBE_URL}}}";

export function MishBabyPicks({ issue, catalog, unsubscribe = broadcastUnsubscribeUrl }: {
  issue: NewsletterIssue;
  catalog: NewsletterCatalog;
  unsubscribe?: string;
}) {
  const site = "https://www.mishbaby.com";
  const guide = catalog.guides.find(({ id }) => id === issue.guideId);
  return (
    <Html lang="en"><Head><title>{issue.subject}</title></Head><Preview>{issue.previewText}</Preview>
      <Body style={{ margin: 0, backgroundColor: "#edf5f4", color: ink, fontFamily: "Arial, Helvetica, sans-serif" }}>
        <Container style={{ width: "100%", maxWidth: 600, margin: "24px auto", backgroundColor: "#fff" }}>
          <Section style={{ backgroundColor: "#d8eeea", padding: "24px 26px 30px", borderTop: `6px solid ${teal}` }}>
            <Link href={site}><Img src={`${site}/mb-logo.png`} alt="MishBaby" width="48" height="48" /></Link>
            <Text style={label}>MishBaby Picks</Text>
            <Heading as="h1" style={{ ...title, fontSize: 37, lineHeight: "42px" }}>{issue.subject}</Heading>
            <Text style={{ ...copy, margin: 0 }}>{issue.intro}</Text>
          </Section>
          <Section style={{ padding: "26px 22px 4px" }}>
            {issue.products.map(({ id, note }) => {
              const product = catalog.products.find((entry) => entry.id === id);
              if (!product) return null;
              const href = `${site}/${encodeURIComponent(product.slug)}`;
              return <Section key={id} style={{ border: "1px solid #d8e7e7", borderRadius: 14, marginBottom: 22 }}>
                <Link href={href}>
                  <Img src={`${product.image}?w=1100&h=660&fit=crop&fm=jpg`} alt={product.name} width="554" height="332"
                    style={{ display: "block", width: "100%", height: "auto", borderRadius: "13px 13px 0 0" }} />
                </Link>
                <Section style={{ padding: "19px 20px 23px" }}>
                  <Heading as="h2" style={title}>{product.name}</Heading>
                  {note && <Text style={copy}>{note}</Text>}
                  <Link href={href} style={{ color: teal, fontSize: 15, fontWeight: 700, textDecoration: "underline" }}>See {product.name} →</Link>
                </Section>
              </Section>;
            })}
            {guide && <Section style={{ backgroundColor: "#fff2dc", borderRadius: 14, padding: "22px 20px" }}>
              <Text style={label}>From the guides</Text><Heading as="h2" style={title}>{guide.title}</Heading>
              <Text style={copy}>{guide.description}</Text>
              <Button href={`${site}/guides/${encodeURIComponent(guide.slug)}`} style={{ backgroundColor: teal, color: "#fff", padding: "12px 20px", borderRadius: 10 }}>Read the guide</Button>
            </Section>}
            <Text style={{ ...copy, margin: "24px 0" }}>See you next week,<br />The MishBaby team</Text>
          </Section>
          <Section style={{ backgroundColor: "#f5f8f8", padding: "20px 26px" }}>
            <Text style={foot}>MishBaby may earn a commission from qualifying purchases through links on our site, at no extra cost to you. As an Amazon Associate we earn from qualifying purchases.</Text>
            <Text style={foot}>You signed up for MishBaby Picks. <Link href={`${site}/privacy`} style={{ color: teal }}>Privacy policy</Link>{" · "}
              <Link href={unsubscribe} style={{ color: teal }}>Unsubscribe</Link>
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}
