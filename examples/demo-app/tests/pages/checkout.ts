import type { Locator, Page } from "@playwright/test";

export class CheckoutPage {
  readonly submit: Locator;
  readonly confirmation: Locator;
  readonly orderTotal: Locator;

  constructor(private readonly page: Page) {
    this.submit = page.getByTestId("checkout-submit");
    this.confirmation = page.getByTestId("order-confirmation");
    this.orderTotal = page.getByTestId("order-total");
  }

  async goto(): Promise<void> {
    await this.page.goto("/checkout");
  }

  async placeOrder(): Promise<void> {
    await this.submit.click();
  }
}
