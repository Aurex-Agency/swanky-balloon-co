import { test, expect, type Page } from "@playwright/test";
import {
  emptyDraft,
  inquirySchema,
  normalizeInquiry,
} from "../src/lib/inquiry";
import { legal } from "../src/data/swanky";

const validDraft = {
  ...emptyDraft,
  eventType: "Birthday",
  eventDate: "2099-10-18",
  venueCity: "Nashville",
  serviceInterests: ["Custom Installations"],
  budgetRange: "I’m not sure yet",
  firstName: "Test",
  lastName: "Inquiry",
  email: "test@example.com",
  phone: "6155550100",
};
const currentVersions = {
  sms: legal.smsDisclosureVersion,
  marketing: legal.marketingSmsDisclosureVersion,
};

async function seed(page: Page, key: string, value: object) {
  await page.addInitScript(
    ([k, v]) => localStorage.setItem(k as string, JSON.stringify(v)),
    [key, value],
  );
}

// What a carrier reviewer sees when opening the opt-in URL with no saved draft.
test("the first screen of /inquire is the SMS opt-in, with nothing bundled", async ({
  page,
  request,
}) => {
  const html = await (await request.get("/inquire")).text();
  expect(html).toContain('id="smsConsent"');
  expect(html).toContain('id="marketingSmsConsent"');
  expect(html).not.toContain('id="consent"');

  await page.goto("/inquire");
  await expect(page.getByLabel("Mobile phone", { exact: true })).toBeVisible();
  const boxes = page.locator('form input[type="checkbox"]');
  await expect(boxes).toHaveCount(2);
  const informational = page.locator("#smsConsent");
  const marketing = page.locator("#marketingSmsConsent");
  await expect(informational).toBeVisible();
  await expect(informational).not.toBeChecked();
  await expect(marketing).not.toBeChecked();

  const informationalLabel = page.locator("label.sms-consent");
  const marketingLabel = page.locator("label.marketing-sms-consent");
  await expect(informationalLabel).toContainText(legal.smsDisclosure);
  await expect(marketingLabel).toContainText(legal.marketingSmsDisclosure);
  // The SMS boxes are for texts only: no terms acceptance or email signup inside.
  for (const label of [informationalLabel, marketingLabel]) {
    await expect(label).not.toContainText(/terms|email/i);
    await expect(label.locator("a")).toHaveCount(0);
  }
  const links = page.locator(".sms-choices .sms-links");
  await expect(
    links.getByRole("link", { name: "Privacy Policy" }),
  ).toHaveAttribute("href", "/privacy");
  await expect(
    links.getByRole("link", { name: "Text Message Terms" }),
  ).toHaveAttribute("href", "/terms#text-messages");
  await expect(
    page.getByLabel("Best way to reach you").locator("option"),
  ).toHaveText(["Email", "Phone call"]);
});

for (const smsConsent of [false, true]) {
  for (const marketingSmsConsent of [false, true]) {
    test(`independent SMS choices: informational=${smsConsent}, marketing=${marketingSmsConsent}`, async ({
      page,
    }) => {
      await seed(page, "swanky-inquiry-v3", {
        draft: validDraft,
        step: 0,
        savedAt: Date.now(),
        smsVersions: currentVersions,
      });
      // Intercept delivery: exercising consent must never send a real inquiry.
      await page.route("**/api/inquiry", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, demo: true }),
        }),
      );
      await page.goto("/inquire");
      const informational = page.locator("#smsConsent");
      const marketing = page.locator("#marketingSmsConsent");
      await expect(informational).not.toBeChecked();
      await expect(marketing).not.toBeChecked();
      await informational.setChecked(smsConsent);
      await marketing.setChecked(marketingSmsConsent);
      for (let i = 0; i < 3; i++)
        await page
          .getByRole("button", { name: "Continue", exact: true })
          .click();
      const pending = page.waitForRequest(
        (r) => r.url().endsWith("/api/inquiry") && r.method() === "POST",
      );
      await page.getByRole("button", { name: "Send My Inquiry" }).click();
      const body = (await pending).postDataJSON();
      const inquiry = normalizeInquiry(inquirySchema.parse(body));
      expect(inquiry.consent.sms.optedIn).toBe(smsConsent);
      expect(inquiry.consent.marketingSms.optedIn).toBe(marketingSmsConsent);
      expect(inquiry.consent.marketing).toBe(marketingSmsConsent);
      if (inquiry.consent.sms.optedIn)
        expect(inquiry.consent.sms.disclosure).toBe(legal.smsDisclosure);
      if (inquiry.consent.marketingSms.optedIn) {
        expect(inquiry.consent.marketingSms.disclosure).toBe(
          legal.marketingSmsDisclosure,
        );
        expect(inquiry.consent.marketingSms.version).toBe(
          legal.marketingSmsDisclosureVersion,
        );
      }
      expect(Number.isNaN(Date.parse(inquiry.submittedAt))).toBe(false);
    });
  }
}

test("older forms never acquire marketing permission", () => {
  const { marketingSmsConsent: omitted, ...olderDraft } = validDraft;
  void omitted;
  const inquiry = normalizeInquiry(inquirySchema.parse(olderDraft));
  expect(inquiry.consent.marketingSms).toEqual({ optedIn: false });
  expect(inquiry.consent.marketing).toBe(false);
});

test("a saved draft keeps SMS choices only for today's disclosures", async ({
  page,
}) => {
  await seed(page, "swanky-inquiry-v3", {
    draft: { ...validDraft, smsConsent: true, marketingSmsConsent: true },
    step: 0,
    savedAt: Date.now(),
    smsVersions: { sms: currentVersions.sms, marketing: "2000-01-01" },
  });
  await page.goto("/inquire");
  await expect(page.locator("#firstName")).toHaveValue("Test");
  await expect(page.locator("#smsConsent")).toBeChecked();
  await expect(page.locator("#marketingSmsConsent")).not.toBeChecked();
});

test("drafts from the old step order restart at Your Details without SMS choices", async ({
  page,
}) => {
  await seed(page, "swanky-inquiry-v2", {
    draft: {
      ...validDraft,
      consent: true,
      smsConsent: true,
      marketingSmsConsent: true,
      preferredContact: "Text message",
    },
    step: 3,
    savedAt: Date.now(),
  });
  await page.goto("/inquire");
  await expect(page.locator("#firstName")).toHaveValue("Test");
  await expect(page.locator("#smsConsent")).not.toBeChecked();
  await expect(page.locator("#marketingSmsConsent")).not.toBeChecked();
  await expect(page.getByLabel("Best way to reach you")).toHaveValue("Email");
});
