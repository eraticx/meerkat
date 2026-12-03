// Development must never open the production data root by default.
process.env["MEERKAT_ENV"] = "development";

await import("./main.js");
