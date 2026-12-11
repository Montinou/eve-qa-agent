// @covers src/auth/**, src/ui/**
// @area auth
import { test, expect } from "./fixtures";
import { DEMO_EMAIL } from "./pages/sign-in";

test("signs in with the demo account and lands on the products page @smoke", async ({ page, signIn }) => {
  await signIn.goto();
  await signIn.signIn();

  await expect(page).toHaveURL(/\/products$/);
  await expect(page.getByRole("heading", { name: "Products" })).toBeVisible();
});

test("keeps the user on /signin when the password is wrong @critical", async ({ page, signIn }) => {
  await signIn.goto();
  await signIn.signIn(DEMO_EMAIL, "wrong-password");

  await expect(signIn.error).toHaveText("Invalid email or password.");
  await expect(page).toHaveURL(/\/signin$/);
});
