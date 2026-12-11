import { test as base, expect } from "@playwright/test";
import { CartPage } from "./pages/cart";
import { CatalogPage } from "./pages/catalog";
import { CheckoutPage } from "./pages/checkout";
import { SignInPage } from "./pages/sign-in";

type PageObjects = {
  signIn: SignInPage;
  catalog: CatalogPage;
  cart: CartPage;
  checkout: CheckoutPage;
};

type AutoFixtures = {
  resetApp: void;
};

export const test = base.extend<PageObjects & AutoFixtures>({
  resetApp: [
    async ({ request }, use) => {
      const response = await request.post("/api/reset");
      expect(response.ok()).toBe(true);
      await use();
    },
    { auto: true },
  ],
  signIn: async ({ page }, use) => {
    await use(new SignInPage(page));
  },
  catalog: async ({ page }, use) => {
    await use(new CatalogPage(page));
  },
  cart: async ({ page }, use) => {
    await use(new CartPage(page));
  },
  checkout: async ({ page }, use) => {
    await use(new CheckoutPage(page));
  },
});

export { expect };
