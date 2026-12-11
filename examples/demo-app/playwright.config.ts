import { defineConfig } from "@playwright/test";

const PORT = 4173;
const BASE_URL = `http://localhost:${PORT}`;
const isCi = Boolean(process.env.CI);

export default defineConfig({
  testDir: "tests",
  // The demo app keeps one in-memory cart, so specs must not run in parallel.
  fullyParallel: false,
  workers: 1,
  retries: isCi ? 1 : 0,
  reporter: isCi
    ? [["blob"]]
    : [
        ["json", { outputFile: "playwright-report/report.json" }],
        // Own folder: the html reporter wipes its output folder, which would delete report.json.
        ["html", { outputFolder: "playwright-html", open: "never" }],
      ],
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
  },
  webServer: {
    command: "npm start",
    url: BASE_URL,
    reuseExistingServer: !isCi,
    env: { PORT: String(PORT) },
  },
});
