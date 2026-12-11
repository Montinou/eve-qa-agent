import type { Locator, Page } from "@playwright/test";

export class CatalogPage {
  readonly searchInput: Locator;
  readonly productCards: Locator;
  readonly productPrice: Locator;
  readonly addToCart: Locator;

  constructor(private readonly page: Page) {
    this.searchInput = page.getByTestId("search-input");
    this.productCards = page.getByTestId("product-card");
    this.productPrice = page.getByTestId("product-price");
    this.addToCart = page.getByTestId("add-to-cart");
  }

  async goto(): Promise<void> {
    await this.page.goto("/products");
  }

  async search(query: string): Promise<void> {
    await this.searchInput.fill(query);
    await this.searchInput.press("Enter");
  }

  async openProduct(name: string): Promise<void> {
    await this.productCards.filter({ hasText: name }).getByRole("link").click();
  }

  async addProductToCart(name: string): Promise<void> {
    await this.openProduct(name);
    await this.addToCart.click();
  }
}
