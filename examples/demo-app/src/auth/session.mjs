export const DEMO_EMAIL = "demo@example.test";
export const DEMO_PASSWORD = "demo-pass";

export function verifyCredentials(email, password) {
  return email === DEMO_EMAIL && password === DEMO_PASSWORD;
}
