import type { Locator, Page } from "@playwright/test";

export const DEMO_EMAIL = "demo@example.test";
export const DEMO_PASSWORD = "demo-pass";

export class SignInPage {
  readonly email: Locator;
  readonly password: Locator;
  readonly submit: Locator;
  readonly error: Locator;

  constructor(private readonly page: Page) {
    this.email = page.getByTestId("email");
    this.password = page.getByTestId("password");
    this.submit = page.getByTestId("signin-submit");
    this.error = page.getByTestId("signin-error");
  }

  async goto(): Promise<void> {
    await this.page.goto("/signin");
  }

  async signIn(email: string = DEMO_EMAIL, password: string = DEMO_PASSWORD): Promise<void> {
    await this.email.fill(email);
    await this.password.fill(password);
    await this.submit.click();
  }
}
