// @covers src/checkout/**, src/cart/**, src/ui/**
// @area checkout
import { test, expect } from "./fixtures";
import type { CartPage } from "./pages/cart";
import type { CatalogPage } from "./pages/catalog";
import type { CheckoutPage } from "./pages/checkout";

// One Desk Lamp costs 40.00 and shipping adds 5.00.
const ONE_DESK_LAMP_TOTAL = "45.00";

async function reachCheckoutWithOneDeskLamp(
  catalog: CatalogPage,
  cart: CartPage,
  checkout: CheckoutPage,
): Promise<void> {
  await catalog.goto();
  await catalog.addProductToCart("Desk Lamp");
  await cart.goto();
  await cart.startCheckout();
  await checkout.placeOrder();
}

test("confirms the order after it is placed @smoke", async ({ catalog, cart, checkout }) => {
  await reachCheckoutWithOneDeskLamp(catalog, cart, checkout);

  await expect(checkout.confirmation).toBeVisible();
});

test("order total is 45.00 for one Desk Lamp @critical", async ({ catalog, cart, checkout }) => {
  await reachCheckoutWithOneDeskLamp(catalog, cart, checkout);

  await expect(checkout.orderTotal).toHaveText(ONE_DESK_LAMP_TOTAL);
});
