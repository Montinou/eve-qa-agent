// @covers src/cart/**, src/ui/**
// @area cart
import { test, expect } from "./fixtures";

// Under DEMO_FAULT=slow-cart the server holds GET /cart for 4000 ms. This limit is shorter than that delay.
// The add-to-cart form redirects to GET /cart and a click waits for that navigation to commit, so the click
// and the cart visit must both fail within the limit. Without the fault each takes milliseconds.
const CART_TIMEOUT_MS = 2000;
test.use({ actionTimeout: CART_TIMEOUT_MS, navigationTimeout: CART_TIMEOUT_MS });

test("adding a product lists it in the cart @smoke", async ({ catalog, cart }) => {
  await catalog.goto();
  await catalog.addProductToCart("Desk Lamp");
  await cart.goto();

  await expect(cart.lines).toHaveCount(1, { timeout: CART_TIMEOUT_MS });
  await expect(cart.lines.first()).toContainText("Desk Lamp", { timeout: CART_TIMEOUT_MS });
  await expect(cart.total).toHaveText("40.00", { timeout: CART_TIMEOUT_MS });
});

test("adding a product twice sums its quantity into the total @critical", async ({ catalog, cart }) => {
  await catalog.goto();
  await catalog.addProductToCart("Notebook");
  await catalog.goto();
  await catalog.addProductToCart("Notebook");
  await cart.goto();

  await expect(cart.lines).toHaveCount(1, { timeout: CART_TIMEOUT_MS });
  await expect(cart.total).toHaveText("10.00", { timeout: CART_TIMEOUT_MS });
});
