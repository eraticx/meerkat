import { defineConfig } from "drizzle-kit";

export default defineConfig({
  casing: "snake_case",
  dbCredentials: {
    url: ":memory:",
  },
  dialect: "sqlite",
  out: "./drizzle",
  schema: "./src/storage/schema.ts",
  strict: true,
});
