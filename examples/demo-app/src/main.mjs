import { createApp } from "./server.mjs";

const DEFAULT_PORT = 4173;
const port = Number(process.env.PORT ?? DEFAULT_PORT);
const fault = process.env.DEMO_FAULT || undefined;

createApp({ fault }).listen(port, () => {
  console.log(`demo app listening on ${port}${fault ? ` with fault ${fault}` : ""}`);
});
