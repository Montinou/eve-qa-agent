import type { Locator, Page } from "@playwright/test";

export class CartPage {
  readonly lines: Locator;
  readonly total: Locator;
  readonly checkoutLink: Locator;

  constructor(private readonly page: Page) {
    this.lines = page.getByTestId("cart-line");
    this.total = page.getByTestId("cart-total");
    this.checkoutLink = page
      .getByRole("main")
      .getByRole("link", { name: "Checkout" });
  }

  async goto(): Promise<void> {
    await this.page.goto("/cart");
  }

  async startCheckout(): Promise<void> {
    await this.checkoutLink.click();
  }
}
