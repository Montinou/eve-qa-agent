// @covers src/catalog/**, src/ui/**
// @area catalog
import { test, expect } from "./fixtures";

test("lists the three demo products @smoke", async ({ catalog }) => {
  await catalog.goto();

  await expect(catalog.productCards).toHaveCount(3);
});

test("search narrows the list to the matching product @critical", async ({ catalog }) => {
  await catalog.goto();
  await catalog.search("Desk");

  await expect(catalog.productCards).toHaveCount(1);
  await expect(catalog.productCards).toContainText("Desk Lamp");
});

test("opens a product detail page that shows its price @smoke", async ({ page, catalog }) => {
  await catalog.goto();
  await catalog.openProduct("Desk Lamp");

  await expect(page).toHaveURL(/\/products\/p-1$/);
  await expect(catalog.productPrice).toHaveText("40.00");
});
